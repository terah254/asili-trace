import { createPlotSchema, MAX_POLYGON_POSITIONS } from '@asili-trace/shared';
import { describe, expect, it } from 'vitest';
import { CaptureError, capturePoint, WalkRecorder } from '../src/core/capture';
import { sample } from './support';

// About 11 m per 0.0001° here.
const START = Date.UTC(2026, 11, 1, 6);
const square = [
  [36.95, -0.42],
  [36.9509, -0.42],
  [36.9509, -0.4191],
  [36.95, -0.4191],
] as const;

function walk(points: readonly (readonly [number, number])[], secondsApart = 60) {
  const recorder = new WalkRecorder();
  points.forEach(([lon, lat], index) =>
    recorder.add(sample(lon, lat, { at: START + index * secondsApart * 1000 })),
  );
  return recorder;
}

describe('a fake (mocked) location', () => {
  it('is refused for a point', () => {
    expect(() => capturePoint(sample(36.95, -0.42, { mocked: true }))).toThrow(
      new CaptureError('mocked_location'),
    );
  });

  it('abandons the whole walk, even if the rest was real', () => {
    const recorder = walk(square.slice(0, 2));
    expect(() =>
      recorder.add(sample(36.9509, -0.4191, { mocked: true, at: START + 200_000 })),
    ).toThrow('mocked_location');
    expect(recorder.abandoned).toBe(true);
    expect(() => recorder.add(sample(36.95, -0.4191, { at: START + 300_000 }))).toThrow(
      'walk_abandoned',
    );
    expect(() => recorder.finish()).toThrow('walk_abandoned');
  });
});

describe('capturePoint', () => {
  it('records the position, accuracy and time', () => {
    expect(capturePoint(sample(36.95, -0.42, { accuracy: 4.2, at: START }))).toEqual({
      captureMethod: 'point',
      geometry: { type: 'Point', coordinates: [36.95, -0.42] },
      gpsAccuracyM: 4.2,
      mockedLocation: false,
      capturedAt: '2026-12-01T06:00:00.000Z',
    });
  });

  it('needs an accuracy', () => {
    expect(() => capturePoint(sample(36.95, -0.42, { accuracy: null }))).toThrow('no_accuracy');
  });
});

describe('WalkRecorder', () => {
  it('makes a boundary the server accepts, with a track point for each corner', () => {
    const capture = walk(square).finish();
    const parsed = createPlotSchema.safeParse({ crop: 'coffee', ...capture });

    expect(parsed.success).toBe(true);
    expect(capture.geometry.coordinates[0]).toHaveLength(5);
    expect(capture.track).toHaveLength(4);
    expect(capture.capturedAt).toBe(new Date(START + 180_000).toISOString());
  });

  it('shows the area while walking', () => {
    // 0.0009° is about 100 m, so this square is about 1 ha.
    expect(walk(square).areaHa).toBeCloseTo(1, 1);
    expect(walk(square.slice(0, 2)).areaHa).toBe(0);
  });

  it('ignores readings that are within the GPS accuracy of the last point', () => {
    const recorder = new WalkRecorder();
    recorder.add(sample(36.95, -0.42, { accuracy: 8, at: START }));
    recorder.add(sample(36.95003, -0.42, { accuracy: 8, at: START + 5000 })); // About 3 m.
    expect(recorder.pointCount).toBe(1);
  });

  it('refuses a boundary that crosses itself or has too few points', () => {
    const [a, b, c, d] = square;
    expect(() => walk([a, c, b, d]).finish()).toThrow('crosses_itself');
    expect(() => walk([a, b]).finish()).toThrow('too_few_points');
  });

  it('stops before the server limit on positions', () => {
    const recorder = new WalkRecorder();
    for (let index = 0; index < MAX_POLYGON_POSITIONS - 1; index += 1) {
      recorder.add(sample(36.95 + index * 0.0002, -0.42, { at: START + index * 1000 }));
    }
    expect(() =>
      recorder.add(sample(37, -0.42, { at: START + MAX_POLYGON_POSITIONS * 1000 })),
    ).toThrow('too_many_points');
  });
});
