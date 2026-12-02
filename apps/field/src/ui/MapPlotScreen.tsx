import type { Crop, LonLat } from '@asili-trace/shared';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Polygon } from 'react-native-svg';
import { capturePoint, WalkRecorder, type LocationSample } from '../core/capture';
import { readLocation, requestLocation, watchLocation } from '../platform/device';
import { Body, Button, Choice, errorMessage, Screen, useApp } from './kit';
import { crops } from './screens';

const SIZE = 280;

/**
 * Draws the walked shape, scaled to fit. No map tiles are downloaded, which saves mobile data.
 */
function WalkShape({ positions }: { positions: readonly LonLat[] }) {
  if (positions.length === 0) return null;
  const xs = positions.map(([x]) => x);
  const ys = positions.map(([, y]) => y);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const scale = (SIZE - 20) / Math.max(maxX - minX, maxY - minY, 1e-6);
  const point = ([x, y]: LonLat) => `${10 + (x - minX) * scale},${SIZE - 10 - (y - minY) * scale}`;
  const last = positions.at(-1);
  const [lastX = 0, lastY = 0] = last ? point(last).split(',').map(Number) : [];

  return (
    <View accessibilityLabel="Plot shape" style={{ alignItems: 'center' }}>
      <Svg width={SIZE} height={SIZE} style={{ backgroundColor: '#f2f5ef', borderRadius: 8 }}>
        <Polygon
          points={positions.map(point).join(' ')}
          fill="rgba(47,107,59,0.25)"
          stroke="#2f6b3b"
          strokeWidth={2}
        />
        <Circle cx={lastX} cy={lastY} r={6} fill="#a1261b" />
      </Svg>
    </View>
  );
}

export function MapPlotScreen({ farmerId }: { farmerId: string }) {
  const { records, t, go, saved } = useApp();
  const [crop, setCrop] = useState<Crop | null>(null);
  const [method, setMethod] = useState<'point' | 'walk' | null>(null);
  const [walking, setWalking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<LocationSample | null>(null);
  // What the screen shows. The recorder itself lives in a ref, because it changes on every reading.
  const [shape, setShape] = useState<{ positions: LonLat[]; areaHa: number }>({
    positions: [],
    areaHa: 0,
  });
  const recorder = useRef(new WalkRecorder());
  const stop = useRef<(() => void) | null>(null);

  // Always stop the GPS when leaving the screen, to save battery.
  useEffect(() => () => stop.current?.(), []);

  async function withLocation(action: () => Promise<void>) {
    setError(null);
    if (!(await requestLocation())) {
      setError(t('locationDenied'));
      return;
    }
    await action().catch((caught: unknown) => setError(errorMessage(t, caught)));
  }

  const save = async (capture: Parameters<typeof records.savePlot>[2]) => {
    if (!crop) return;
    await records.savePlot(farmerId, crop, capture);
    saved();
    go({ name: 'farmer', id: farmerId });
  };

  const takePoint = () => withLocation(async () => save(capturePoint(await readLocation())));

  const startWalk = () =>
    withLocation(async () => {
      recorder.current = new WalkRecorder();
      setShape({ positions: [], areaHa: 0 });
      setWalking(true);
      stop.current = await watchLocation((sample) => {
        setLatest(sample);
        try {
          recorder.current.add(sample);
          setShape({ positions: [...recorder.current.positions], areaHa: recorder.current.areaHa });
        } catch (caught) {
          setError(errorMessage(t, caught));
          if (recorder.current.abandoned) {
            stop.current?.();
            setWalking(false);
          }
        }
      });
    });

  const finishWalk = () =>
    withLocation(async () => {
      stop.current?.();
      stop.current = null;
      setWalking(false);
      await save(recorder.current.finish());
    });

  return (
    <Screen title={t('mapPlot')}>
      <Choice
        label={t('crop')}
        value={crop}
        onChange={setCrop}
        options={crops.map((value) => ({ value, label: t(value) }))}
      />
      <Choice
        label={t('mapPlot')}
        value={method}
        onChange={(value) => !walking && setMethod(value)}
        options={[
          { value: 'point', label: t('capturePoint') },
          { value: 'walk', label: t('captureWalk') },
        ]}
      />
      {latest?.coords.accuracy != null ? (
        <Body tone="muted">{t('accuracy', { metres: Math.round(latest.coords.accuracy) })}</Body>
      ) : null}
      {method === 'point' ? (
        <Button label={t('takePoint')} disabled={!crop} onPress={takePoint} />
      ) : null}
      {method === 'walk' ? (
        <>
          <Body tone="muted">{t('walkHelp')}</Body>
          <WalkShape positions={shape.positions} />
          <Body>
            {t('walkPoints', {
              count: shape.positions.length,
              area: shape.areaHa.toFixed(2),
            })}
          </Body>
          {walking ? (
            <Button label={t('finishWalk')} onPress={finishWalk} />
          ) : (
            <Button label={t('startWalk')} disabled={!crop} onPress={startWalk} />
          )}
        </>
      ) : null}
      {error ? <Body tone="error">{error}</Body> : null}
      <Button
        label={t('cancel')}
        kind="secondary"
        onPress={() => {
          stop.current?.();
          go({ name: 'farmer', id: farmerId });
        }}
      />
    </Screen>
  );
}
