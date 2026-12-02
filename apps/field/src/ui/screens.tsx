import type { Crop } from '@asili-trace/shared';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import type { FarmerRow, PlotRow, TodaySummary } from '../core/records';
import type { FailedRequest } from '../core/sync';
import { Body, Button, Card, Checkbox, Choice, errorMessage, Field, Screen, useApp } from './kit';

/** Reloads data when the screen opens. */
function useLoad<T>(load: () => Promise<T>, initial: T): [T, () => void] {
  const [value, setValue] = useState(initial);
  const reload = useCallback(() => {
    load().then(setValue, () => undefined);
  }, [load]);
  useEffect(reload, [reload]);
  return [value, reload];
}

export function HomeScreen({ syncBanner }: { syncBanner: React.ReactNode }) {
  const { records, t, go } = useApp();
  const load = useCallback(() => records.today(), [records]);
  const [today] = useLoad<TodaySummary | null>(load, null);

  return (
    <Screen title={t('appName')}>
      {syncBanner}
      <Card>
        <Text style={{ fontWeight: '700', fontSize: 18 }}>{t('today')}</Text>
        {today ? (
          <>
            <Body>{t('todayDeliveries', { count: today.deliveries, kg: today.kilograms })}</Body>
            <Body>{t('todayFarmers', { count: today.farmersRegistered })}</Body>
            <Body>{t('todayPlots', { count: today.plotsMapped })}</Body>
          </>
        ) : (
          <Body tone="muted">{t('loading')}</Body>
        )}
      </Card>
      <Button label={t('farmers')} onPress={() => go({ name: 'farmers' })} />
      <Button label={t('newFarmer')} kind="secondary" onPress={() => go({ name: 'register' })} />
    </Screen>
  );
}

export function FarmersScreen() {
  const { records, t, go } = useApp();
  const [search, setSearch] = useState('');
  const load = useCallback(() => records.searchFarmers(search), [records, search]);
  const [farmers] = useLoad<FarmerRow[]>(load, []);

  return (
    <View style={{ flex: 1, padding: 16, gap: 12 }}>
      <Field label={t('search')} value={search} onChangeText={setSearch} />
      <FlatList
        data={farmers}
        keyExtractor={(farmer) => farmer.id}
        ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        ListEmptyComponent={<Body tone="muted">{t('noFarmers')}</Body>}
        renderItem={({ item }) => (
          <Card onPress={() => go({ name: 'farmer', id: item.id })}>
            <Text style={{ fontSize: 17, fontWeight: '600' }}>{item.full_name}</Text>
            <Body tone="muted">
              {item.member_number} · {item.has_consent ? t('consentActive') : t('consentMissing')}
              {item.sync === 'pending' ? ` · ${t('notSentYet')}` : ''}
              {item.sync === 'failed' ? ` · ${t('refused')}` : ''}
            </Body>
          </Card>
        )}
      />
      <Button label={t('back')} kind="secondary" onPress={() => go({ name: 'home' })} />
    </View>
  );
}

function ConsentText({
  readAloud,
  onChange,
}: {
  readAloud: boolean;
  onChange: (v: boolean) => void;
}) {
  const { records, t, language } = useApp();
  const load = useCallback(() => records.consentTexts(), [records]);
  const [texts] = useLoad(load, []);
  const text = texts.find((item) => item.language === language) ?? texts[0];

  return (
    <Card>
      <Text style={{ fontWeight: '700', fontSize: 18 }}>{t('consentTitle')}</Text>
      {text ? <Body>{text.body}</Body> : <Body tone="muted">{t('consentNoText')}</Body>}
      {text?.version.startsWith('draft-') ? (
        <Body tone="error">{t('consentPlaceholder')}</Body>
      ) : null}
      <Checkbox label={t('consentRead')} checked={readAloud} onChange={onChange} />
    </Card>
  );
}

/** The version of the consent text shown to the farmer. */
function useConsentVersion(): string | null {
  const { records, language } = useApp();
  const load = useCallback(() => records.consentTexts(), [records]);
  const [texts] = useLoad(load, []);
  return (texts.find((item) => item.language === language) ?? texts[0])?.version ?? null;
}

export function RegisterFarmerScreen() {
  const { records, t, go, saved } = useApp();
  const version = useConsentVersion();
  const [form, setForm] = useState({ memberNumber: '', fullName: '', phone: '', nationalId: '' });
  const [gender, setGender] = useState<'female' | 'male' | 'other' | null>(null);
  const [readAloud, setReadAloud] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });

  async function save() {
    try {
      const id = await records.registerFarmer({
        memberNumber: form.memberNumber,
        fullName: form.fullName,
        ...(form.phone ? { phone: form.phone } : {}),
        ...(form.nationalId ? { nationalId: form.nationalId } : {}),
        ...(gender ? { gender } : {}),
        consentTextVersion: version ?? '',
        consentReadAloud: readAloud,
      });
      saved();
      go({ name: 'farmer', id });
    } catch (caught) {
      setError(errorMessage(t, caught));
    }
  }

  return (
    <Screen title={t('newFarmer')}>
      <Field
        label={t('memberNumber')}
        value={form.memberNumber}
        onChangeText={set('memberNumber')}
      />
      <Field label={t('fullName')} value={form.fullName} onChangeText={set('fullName')} />
      <Field
        label={t('phone')}
        value={form.phone}
        onChangeText={set('phone')}
        keyboardType="phone-pad"
      />
      <Field label={t('nationalId')} value={form.nationalId} onChangeText={set('nationalId')} />
      <Choice
        label={t('gender')}
        value={gender}
        onChange={setGender}
        options={[
          { value: 'female', label: t('female') },
          { value: 'male', label: t('male') },
          { value: 'other', label: t('other') },
        ]}
      />
      <ConsentText readAloud={readAloud} onChange={setReadAloud} />
      {error ? <Body tone="error">{error}</Body> : null}
      <Button label={t('save')} disabled={!version} onPress={save} />
      <Button label={t('cancel')} kind="secondary" onPress={() => go({ name: 'home' })} />
    </Screen>
  );
}

const statusKey = {
  pending: 'statusPending',
  ok: 'statusOk',
  flagged: 'statusFlagged',
  rejected: 'statusRejected',
} as const;

export function FarmerScreen({ id }: { id: string }) {
  const { records, t, go, saved } = useApp();
  const loadFarmer = useCallback(() => records.farmer(id), [records, id]);
  const loadPlots = useCallback(() => records.plotsFor(id), [records, id]);
  const [farmer, reloadFarmer] = useLoad<FarmerRow | null>(loadFarmer, null);
  const [plots] = useLoad<PlotRow[]>(loadPlots, []);
  const version = useConsentVersion();
  const [confirming, setConfirming] = useState<'withdraw' | 'give' | null>(null);
  const [readAloud, setReadAloud] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!farmer) return <Screen title={t('loading')}>{null}</Screen>;

  async function change(action: () => Promise<void>) {
    try {
      await action();
      saved();
      setConfirming(null);
      reloadFarmer();
    } catch (caught) {
      setError(errorMessage(t, caught));
    }
  }

  return (
    <Screen title={farmer.full_name}>
      <Body tone="muted">
        {farmer.member_number} · {farmer.has_consent ? t('consentActive') : t('consentMissing')}
      </Body>
      <Text style={{ fontWeight: '700', fontSize: 18 }}>{t('plots')}</Text>
      {plots.length === 0 ? <Body tone="muted">{t('noPlots')}</Body> : null}
      {plots.map((plot) => (
        <Card key={plot.id}>
          <Body>
            {t(plot.crop)} · {plot.area_ha ? t('area', { area: plot.area_ha }) : '–'} ·{' '}
            {t(statusKey[plot.status])}
          </Body>
        </Card>
      ))}
      {farmer.has_consent ? (
        <>
          <Button label={t('mapPlot')} onPress={() => go({ name: 'map', farmerId: id })} />
          <Button
            label={t('recordDelivery')}
            onPress={() => go({ name: 'delivery', farmerId: id })}
          />
          {confirming === 'withdraw' ? (
            <Card>
              <Body>{t('withdrawConfirm')}</Body>
              <Button
                label={t('withdrawConsent')}
                kind="danger"
                onPress={() => change(() => records.withdrawConsent(id))}
              />
              <Button label={t('cancel')} kind="secondary" onPress={() => setConfirming(null)} />
            </Card>
          ) : (
            <Button
              label={t('withdrawConsent')}
              kind="secondary"
              onPress={() => setConfirming('withdraw')}
            />
          )}
        </>
      ) : confirming === 'give' ? (
        <>
          <ConsentText readAloud={readAloud} onChange={setReadAloud} />
          <Button
            label={t('giveConsent')}
            disabled={!version}
            onPress={() => change(() => records.giveConsent(id, version ?? '', readAloud))}
          />
        </>
      ) : (
        <Button label={t('giveConsent')} onPress={() => setConfirming('give')} />
      )}
      {error ? <Body tone="error">{error}</Body> : null}
      <Button label={t('back')} kind="secondary" onPress={() => go({ name: 'farmers' })} />
    </Screen>
  );
}

export function DeliveryScreen({ farmerId }: { farmerId: string }) {
  const { records, t, go, saved } = useApp();
  const load = useCallback(() => records.plotsFor(farmerId), [records, farmerId]);
  const [plots] = useLoad<PlotRow[]>(load, []);
  const usable = plots.filter((plot) => plot.status !== 'rejected');
  const [plotId, setPlotId] = useState<string | null>(null);
  const [form, setForm] = useState({ weightKg: '', grade: '', collectionPoint: '' });
  const [error, setError] = useState<string | null>(null);
  const plot = usable.find((item) => item.id === plotId) ?? null;

  async function save() {
    try {
      if (!plot) throw new Error('No plot');
      await records.recordDelivery({ farmerId, plotId: plot.id, crop: plot.crop, ...form });
      saved();
      go({ name: 'farmer', id: farmerId });
    } catch (caught) {
      setError(errorMessage(t, caught));
    }
  }

  return (
    <Screen title={t('recordDelivery')}>
      {usable.length === 0 ? <Body tone="muted">{t('noPlots')}</Body> : null}
      <Choice
        label={t('plot')}
        value={plotId}
        onChange={setPlotId}
        options={usable.map((item, index) => ({
          value: item.id,
          label: `${index + 1}. ${t(item.crop)}${item.area_ha ? ` (${item.area_ha} ha)` : ''}`,
        }))}
      />
      <Field
        label={t('weightKg')}
        value={form.weightKg}
        onChangeText={(weightKg) => setForm({ ...form, weightKg })}
        keyboardType="decimal-pad"
      />
      <Field
        label={t('grade')}
        value={form.grade}
        onChangeText={(grade) => setForm({ ...form, grade })}
      />
      <Field
        label={t('collectionPoint')}
        value={form.collectionPoint}
        onChangeText={(collectionPoint) => setForm({ ...form, collectionPoint })}
      />
      {error ? <Body tone="error">{error}</Body> : null}
      <Button label={t('save')} disabled={!plot} onPress={save} />
      <Button
        label={t('cancel')}
        kind="secondary"
        onPress={() => go({ name: 'farmer', id: farmerId })}
      />
    </Screen>
  );
}

export function ProblemsScreen() {
  const { engine, t, go } = useApp();
  const load = useCallback(() => engine.failedRequests(), [engine]);
  const [failed] = useLoad<FailedRequest[]>(load, []);
  return (
    <Screen title={t('problems')}>
      {failed.length === 0 ? <Body tone="muted">{t('noProblems')}</Body> : null}
      {failed.map((item) => (
        <Card key={item.id}>
          <Body>{item.entityType}</Body>
          <Body tone="error">{item.error}</Body>
        </Card>
      ))}
      <Button label={t('back')} kind="secondary" onPress={() => go({ name: 'home' })} />
    </Screen>
  );
}

export const crops: readonly Crop[] = ['coffee', 'macadamia'];
