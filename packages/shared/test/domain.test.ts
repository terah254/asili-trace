import { describe, expect, it } from 'vitest';
import {
  createDeliverySchema,
  createPlotSchema,
  hasLoneSurrogate,
  MAX_POLYGON_POSITIONS,
  registerFarmerSchema,
} from '../src/index.js';

const square = [
  [36.95, -0.42],
  [36.951, -0.42],
  [36.951, -0.419],
  [36.95, -0.419],
  [36.95, -0.42],
];

const plot = {
  crop: 'coffee',
  captureMethod: 'walked_polygon',
  geometry: { type: 'Polygon', coordinates: [square] },
  gpsAccuracyM: 4.832,
  track: [
    { at: 1_800_000_000_000, accuracyM: 3 },
    { at: 1_800_000_060_000, accuracyM: 4.832 },
    { at: 1_800_000_120_000, accuracyM: 4 },
    { at: 1_800_000_180_000, accuracyM: 3.5 },
  ],
  mockedLocation: false,
  capturedAt: '2026-12-01T09:30:00Z',
};

describe('createPlotSchema', () => {
  it('accepts a walked polygon, a drawn polygon and a point', () => {
    expect(createPlotSchema.safeParse(plot).success).toBe(true);
    const { track: _track, gpsAccuracyM: _accuracy, ...drawn } = plot;
    expect(createPlotSchema.safeParse({ ...drawn, captureMethod: 'drawn_polygon' }).success).toBe(
      true,
    );
    const { track: _unused, ...point } = plot;
    expect(
      createPlotSchema.safeParse({
        ...point,
        captureMethod: 'point',
        geometry: { type: 'Point', coordinates: [36.95, -0.42] },
      }).success,
    ).toBe(true);
  });

  it('accepts an ID chosen by the phone, but only a UUIDv7', () => {
    const v7 = '01939c5e-7a00-7000-8000-000000000001';
    expect(createPlotSchema.safeParse({ ...plot, id: v7 }).success).toBe(true);
    const v4 = '4f1c2a3e-1b2c-4d5e-8f90-123456789abc';
    expect(createPlotSchema.safeParse({ ...plot, id: v4 }).success).toBe(false);
  });

  it.each([
    ['an open ring', { geometry: { type: 'Polygon', coordinates: [square.slice(0, 4)] } }],
    ['too few positions', { geometry: { type: 'Polygon', coordinates: [square.slice(0, 3)] } }],
    ['no rings', { geometry: { type: 'Polygon', coordinates: [] } }],
    ['a polygon recorded as a point', { captureMethod: 'point' }],
    ['a point recorded as walked', { geometry: { type: 'Point', coordinates: [36.95, -0.42] } }],
    ['a latitude above 90', { geometry: { type: 'Point', coordinates: [0, 91] } }],
    ['a missing mocked-location value', { mockedLocation: undefined }],
    ['a GPS capture without its accuracy', { gpsAccuracyM: undefined }],
    ['an area supplied by the client', { areaHa: '1.0000' }],
    ['a walk without its track', { track: undefined }],
    ['a track with a point missing', { track: plot.track.slice(0, 3) }],
    ['a track whose times go backwards', { track: plot.track.toReversed() }],
    ['an accuracy that is not the worst in the track', { gpsAccuracyM: 4 }],
  ])('rejects %s', (_name, change) => {
    expect(createPlotSchema.safeParse({ ...plot, ...change }).success).toBe(false);
  });
});

describe('polygon size', () => {
  /** A closed ring with exactly this many positions. */
  const ring = (count: number) => [
    ...Array.from({ length: count - 1 }, (_, index) => [index / 1e6, 0]),
    [0, 0],
  ];
  const { track: _track, gpsAccuracyM: _accuracy, ...drawn } = plot;
  const accepts = (...counts: number[]) =>
    createPlotSchema.safeParse({
      ...drawn,
      captureMethod: 'drawn_polygon',
      geometry: { type: 'Polygon', coordinates: counts.map(ring) },
    }).success;

  it('is limited in total, so extra rings cannot get around the limit', () => {
    expect(accepts(MAX_POLYGON_POSITIONS)).toBe(true);
    expect(accepts(MAX_POLYGON_POSITIONS + 1)).toBe(false);
    expect(accepts(MAX_POLYGON_POSITIONS - 4, 4)).toBe(true);
    expect(accepts(MAX_POLYGON_POSITIONS - 4, 5)).toBe(false);
  });
});

describe('createDeliverySchema', () => {
  const delivery = {
    farmerId: '01939c5e-7a00-7000-8000-000000000001',
    plotId: '01939c5e-7a00-7000-8000-000000000002',
    crop: 'coffee',
    weightKg: '12.5',
    grade: 'AA',
    deliveredAt: '2026-12-01T09:30:00+03:00',
    collectionPoint: 'Synthetic Station 1',
  };

  it.each(['0.001', '12', '12.5', '999999999.999'])('accepts a weight of %s kg', (weightKg) => {
    expect(createDeliverySchema.safeParse({ ...delivery, weightKg }).success).toBe(true);
  });

  it.each(['0', '0.000', '-1', '1.2345', '1e3', '1000000000', '01', '.5', ' 1', 12.5])(
    'rejects a weight of %j',
    (weightKg) => {
      expect(createDeliverySchema.safeParse({ ...delivery, weightKg }).success).toBe(false);
    },
  );
});

describe('registerFarmerSchema', () => {
  const farmer = {
    memberNumber: 'M-001',
    fullName: 'Synthetic Farmer',
    consent: {
      textVersion: 'draft-0-en',
      channel: 'in_person',
      givenAt: '2026-12-01T09:30:00Z',
    },
  };

  it('needs consent', () => {
    expect(registerFarmerSchema.safeParse(farmer).success).toBe(true);
    expect(registerFarmerSchema.safeParse({ ...farmer, consent: undefined }).success).toBe(false);
  });

  it.each(['0712345678', '+254812345678', '+25471234567', '+255712345678'])(
    'rejects the phone number %s',
    (phone) => {
      expect(registerFarmerSchema.safeParse({ ...farmer, phone }).success).toBe(false);
    },
  );

  it('puts national IDs into one form, so duplicates match', () => {
    const parsed = registerFarmerSchema.parse({ ...farmer, nationalId: ' ab12345 ' });
    expect(parsed.nationalId).toBe('AB12345');
  });

  it.each([
    ['NUL characters', 'Bad\0Name'],
    ['lone surrogates', 'Bad\ud800Name'],
    ['blank text', '   '],
  ])('rejects names with %s', (_name, fullName) => {
    expect(registerFarmerSchema.safeParse({ ...farmer, fullName }).success).toBe(false);
  });
});

describe('hasLoneSurrogate', () => {
  it.each([
    ['plain text', 'Synthetic', false],
    ['a complete pair (emoji)', 'a😀b', false],
    ['a high half on its own', 'a\ud83d', true],
    ['a low half on its own', '\ude00b', true],
    ['halves in the wrong order', '\ude00\ud83d', true],
  ])('handles %s', (_name, text, expected) => {
    expect(hasLoneSurrogate(text)).toBe(expected);
    // Node has isWellFormed, so it can check the hand-written version.
    expect(hasLoneSurrogate(text)).toBe(!text.isWellFormed());
  });
});
