import * as Network from 'expo-network';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, SafeAreaView, Text, View } from 'react-native';
import { ApiClient, SignedOutError } from './core/api';
import { FieldRecords } from './core/records';
import { SyncEngine, type SyncResult, type SyncStatus } from './core/sync';
import { phoneLanguage, translate, type Language, type MessageKey } from './i18n';
import { newId, openDatabase, secureStore } from './platform/device';
import {
  AppContext,
  Body,
  Button,
  Field,
  Screen,
  styles,
  type AppContextValue,
  type Route,
} from './ui/kit';
import { MapPlotScreen } from './ui/MapPlotScreen';
import {
  DeliveryScreen,
  FarmerScreen,
  FarmersScreen,
  HomeScreen,
  ProblemsScreen,
  RegisterFarmerScreen,
} from './ui/screens';

/** How often to try sending while the app is open. A change in the network also triggers it. */
const SYNC_EVERY_MS = 60_000;

interface Services {
  records: FieldRecords;
  engine: SyncEngine;
  client: ApiClient;
}

type Stage = 'loading' | 'setup' | 'signin' | 'ready' | { failed: string };

export default function App() {
  const [services, setServices] = useState<Services | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [language, setLanguage] = useState<Language>(phoneLanguage);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [lastResult, setLastResult] = useState<SyncResult | null>(null);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  /** Seconds until the next attempt, when the server asked us to wait. */
  const [retryIn, setRetryIn] = useState<number | null>(null);

  const t = useCallback(
    (key: MessageKey, values?: Record<string, string | number>) => translate(language, key, values),
    [language],
  );

  // Opens the encrypted database and checks whether the phone is set up and signed in.
  useEffect(() => {
    (async () => {
      const db = await openDatabase();
      const client = new ApiClient(secureStore, (url, init) => fetch(url, init));
      setServices({
        records: new FieldRecords(db, newId),
        engine: new SyncEngine(db, client),
        client,
      });
      if (!(await client.registration())) setStage('setup');
      else setStage((await client.hasSession()) ? 'ready' : 'signin');
    })().catch((error: unknown) =>
      setStage({ failed: error instanceof Error ? error.message : String(error) }),
    );
  }, []);

  const sync = useCallback(
    async (download = false) => {
      if (!services || stage !== 'ready') return;
      setSyncing(true);
      try {
        const result = await services.engine.sync({ download });
        setLastResult(result);
        setOnline(result.state !== 'offline');
        if (result.state === 'signed_out') setStage('signin');
        if (result.state === 'busy') setRetryIn(result.retryAfter ?? 30);
      } catch (error) {
        if (error instanceof SignedOutError) setStage('signin');
      } finally {
        setStatus(await services.engine.status());
        setSyncing(false);
      }
    },
    [services, stage],
  );

  // Sends regularly, and as soon as the phone reconnects.
  useEffect(() => {
    if (stage !== 'ready') return;
    // The first sync also downloads. It starts from a timer, so it doesn't update state during
    // this effect.
    const first = setTimeout(() => void sync(true), 0);
    const timer = setInterval(() => void sync(), SYNC_EVERY_MS);
    const subscription = Network.addNetworkStateListener((state) => {
      setOnline(state.isConnected === true);
      if (state.isConnected) void sync();
    });
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      subscription.remove();
    };
  }, [stage, sync]);

  // Tries again when the server said it would be ready.
  useEffect(() => {
    if (retryIn === null) return;
    const timer = setTimeout(() => {
      setRetryIn(null);
      void sync();
    }, retryIn * 1000);
    return () => clearTimeout(timer);
  }, [retryIn, sync]);

  // The Android back button goes home instead of closing the app.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route.name === 'home') return false;
      setRoute({ name: 'home' });
      return true;
    });
    return () => subscription.remove();
  }, [route]);

  const context = useMemo<AppContextValue | null>(
    () =>
      services && {
        ...services,
        language,
        t,
        go: setRoute,
        saved: () => void sync(),
      },
    [services, language, t, sync],
  );

  let content: React.ReactNode;
  if (typeof stage === 'object') {
    content = (
      <Screen title={t('appName')}>
        <Body tone="error">{stage.failed}</Body>
      </Screen>
    );
  } else if (stage === 'loading' || !services || !context) {
    content = <Screen title={t('loading')}>{null}</Screen>;
  } else if (stage === 'setup') {
    content = <SetupScreen client={services.client} t={t} done={() => setStage('signin')} />;
  } else if (stage === 'signin') {
    content = <SignInScreen client={services.client} t={t} done={() => setStage('ready')} />;
  } else {
    const banner = (
      <SyncBanner
        t={t}
        online={online}
        syncing={syncing}
        status={status}
        result={lastResult}
        onSync={() => void sync(true)}
        onProblems={() => setRoute({ name: 'problems' })}
      />
    );
    content = (
      <AppContext.Provider value={context}>
        <ScreenFor route={route} banner={banner} />
        {route.name === 'home' ? (
          <View style={{ padding: 16, gap: 12 }}>
            <Button
              label={t('language')}
              kind="secondary"
              onPress={() => setLanguage(language === 'en' ? 'sw' : 'en')}
            />
            <Button
              label={t('signOut')}
              kind="secondary"
              onPress={() => void services.client.signOut().then(() => setStage('signin'))}
            />
          </View>
        ) : null}
      </AppContext.Provider>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}>
      <StatusBar style="dark" />
      {content}
    </SafeAreaView>
  );
}

function ScreenFor({ route, banner }: { route: Route; banner: React.ReactNode }) {
  switch (route.name) {
    case 'home':
      return <HomeScreen syncBanner={banner} />;
    case 'farmers':
      return <FarmersScreen />;
    case 'farmer':
      return <FarmerScreen id={route.id} />;
    case 'register':
      return <RegisterFarmerScreen />;
    case 'map':
      return <MapPlotScreen farmerId={route.farmerId} />;
    case 'delivery':
      return <DeliveryScreen farmerId={route.farmerId} />;
    case 'problems':
      return <ProblemsScreen />;
  }
}

type Translate = AppContextValue['t'];

/** Shows clearly whether the phone is online and what still has to be sent. */
function SyncBanner(props: {
  t: Translate;
  online: boolean;
  syncing: boolean;
  status: SyncStatus | null;
  result: SyncResult | null;
  onSync: () => void;
  onProblems: () => void;
}) {
  const { t, online, syncing, status, result } = props;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.banner, online ? styles.bannerOnline : styles.bannerOffline]}
    >
      <Text style={{ fontWeight: '700', fontSize: 16 }}>
        {syncing ? t('syncing') : online ? t('online') : t('offline')}
      </Text>
      {status && status.pending > 0 ? (
        <Body>{t('waitingToSend', { count: status.pending })}</Body>
      ) : (
        <Body>{t('allSent')}</Body>
      )}
      {result?.state === 'busy' ? <Body tone="muted">{t('serverBusy')}</Body> : null}
      <Body tone="muted">
        {status?.lastSyncAt
          ? t('lastSync', { time: new Date(status.lastSyncAt).toLocaleTimeString() })
          : t('neverSynced')}
      </Body>
      {status && status.failed > 0 ? (
        <Button
          label={t('needAttention', { count: status.failed })}
          kind="danger"
          onPress={props.onProblems}
        />
      ) : null}
      <Button label={t('syncNow')} kind="secondary" disabled={syncing} onPress={props.onSync} />
    </View>
  );
}

function SetupScreen({ client, t, done }: { client: ApiClient; t: Translate; done: () => void }) {
  const [form, setForm] = useState({ apiUrl: 'https://', deviceId: '', deviceSecret: '' });
  const [error, setError] = useState<string | null>(null);
  return (
    <Screen title={t('setupTitle')}>
      <Body tone="muted">{t('setupHelp')}</Body>
      <Field
        label={t('apiUrl')}
        value={form.apiUrl}
        autoCapitalize="none"
        keyboardType="url"
        onChangeText={(apiUrl) => setForm({ ...form, apiUrl })}
      />
      <Field
        label={t('deviceId')}
        value={form.deviceId}
        autoCapitalize="none"
        onChangeText={(deviceId) => setForm({ ...form, deviceId })}
      />
      <Field
        label={t('deviceSecret')}
        value={form.deviceSecret}
        autoCapitalize="none"
        secureTextEntry
        onChangeText={(deviceSecret) => setForm({ ...form, deviceSecret })}
      />
      {error ? <Body tone="error">{error}</Body> : null}
      <Button
        label={t('setupSave')}
        onPress={() =>
          void client
            .register(form)
            .then(done)
            .catch(() => setError(t('error_invalid')))
        }
      />
    </Screen>
  );
}

function SignInScreen({ client, t, done }: { client: ApiClient; t: Translate; done: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Screen title={t('signInTitle')}>
      <Field
        label={t('pin')}
        value={pin}
        onChangeText={setPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      {error ? <Body tone="error">{error}</Body> : null}
      <Button
        label={t('signIn')}
        disabled={pin.length !== 6}
        onPress={() =>
          void client
            .signIn(pin)
            .then(() => {
              setPin('');
              done();
            })
            .catch((caught: unknown) =>
              setError(caught instanceof SignedOutError ? t('signInFailed') : t('offline')),
            )
        }
      />
    </Screen>
  );
}
