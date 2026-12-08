import { describe, expect, it } from 'vitest';
import {
  buildEudrFeatureCollection,
  EUDR_MAX_BYTES,
  eudrGeometryProblems,
  serializeEudrGeoJson,
  signedRingArea,
  toEudrGeometry,
  validateEudrGeoJson,
  type EudrGeometry,
  type LonLat,
} from '../src/index.js';

const square: LonLat[] = [
  [36.95, -0.42],
  [36.952, -0.42],
  [36.952, -0.418],
  [36.95, -0.418],
  [36.95, -0.42],
];
const polygon = (ring: LonLat[]): EudrGeometry => ({ type: 'Polygon', coordinates: [ring] });
const fileOf = (geometry: unknown, properties: object = { ProducerCountry: 'KE' }) =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry, properties }],
  });

describe('toEudrGeometry', () => {
  it('rounds to 6 decimal places and removes positions that rounding made the same', () => {
    const { geometry } = toEudrGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [36.9500001234, -0.4200001234],
          [36.9500004567, -0.4200004567], // the same as the first after rounding
          [36.952, -0.42],
          [36.952, -0.418],
          [36.95, -0.418],
          [36.9500001234, -0.4200001234],
        ],
      ],
    });
    expect(geometry).toEqual(polygon(square));
  });

  it('makes outer rings counterclockwise and drops holes, which the EUDR system refuses', () => {
    const hole: LonLat[] = [
      [36.9505, -0.4195],
      [36.9505, -0.4185],
      [36.9515, -0.4185],
      [36.9515, -0.4195],
      [36.9505, -0.4195],
    ];
    const { geometry, holesDropped } = toEudrGeometry({
      type: 'Polygon',
      coordinates: [[...square].reverse(), hole],
    });
    expect(holesDropped).toBe(1);
    expect(geometry.type === 'Polygon' && signedRingArea(geometry.coordinates[0])).toBeGreaterThan(
      0,
    );
    expect(eudrGeometryProblems(geometry)).toEqual([]);
  });

  it('rounds points and never writes -0', () => {
    expect(toEudrGeometry({ type: 'Point', coordinates: [36.12345678, -0.0000001] })).toEqual({
      geometry: { type: 'Point', coordinates: [36.123457, 0] },
      holesDropped: 0,
    });
  });
});

describe('eudrGeometryProblems', () => {
  it('accepts a valid polygon and point', () => {
    expect(eudrGeometryProblems(polygon(square))).toEqual([]);
    expect(eudrGeometryProblems({ type: 'Point', coordinates: [36.95, -0.42] })).toEqual([]);
  });

  it.each([
    ['an open polygon', polygon(square.slice(0, 4)), 'open'],
    ['a clockwise polygon', polygon([...square].reverse()), 'clockwise'],
    [
      'a figure eight',
      polygon([
        [36.95, -0.42],
        [36.952, -0.418],
        [36.952, -0.42],
        [36.95, -0.418],
        [36.95, -0.42],
      ]),
      'crosses',
    ],
    [
      'a straight line',
      polygon([
        [36.95, -0.42],
        [36.951, -0.42],
        [36.952, -0.42],
        [36.95, -0.42],
      ]),
      'straight line',
    ],
    [
      'a repeated position',
      polygon([square[0] as LonLat, ...square.slice(0, 2), ...square.slice(2)]),
      'repeats',
    ],
    ['a hole', { type: 'Polygon', coordinates: [square, square] }, 'one ring'],
    ['too few positions', polygon(square.slice(0, 3)), 'at least 4'],
    ['a latitude out of range', { type: 'Point', coordinates: [36.95, 91] }, '±90'],
    ['a line', { type: 'LineString', coordinates: square }, 'LineString'],
  ])('refuses %s', (_name, geometry, problem) => {
    expect(eudrGeometryProblems(geometry).join(' ')).toContain(problem);
  });
});

describe('the EUDR GeoJSON file', () => {
  const file = serializeEudrGeoJson(
    buildEudrFeatureCollection([
      { plotId: 'plot-polygon', geometry: polygon(square) },
      {
        plotId: 'plot-point',
        geometry: { type: 'Point', coordinates: [37.5, -0.1] },
        pointAreaHa: 1.23456,
      },
      { plotId: 'plot-unknown-area', geometry: { type: 'Point', coordinates: [37.5, -0.2] } },
    ]),
  );

  it('validates, with every coordinate written to exactly 6 decimal places', () => {
    expect(validateEudrGeoJson(file)).toEqual([]);
    expect(file).toContain('[37.500000,-0.100000]');
    expect(file).not.toMatch(/\d\.\d{7,}/);
  });

  it('is a WGS 84 FeatureCollection in longitude, latitude order with the EC property names', () => {
    const parsed = JSON.parse(file) as {
      crs?: unknown;
      features: { geometry: { coordinates: unknown }; properties: Record<string, unknown> }[];
    };
    expect(parsed.crs).toBeUndefined(); // RFC 7946: WGS 84 is implied
    expect(parsed.features.map((feature) => feature.properties)).toEqual([
      { ProducerCountry: 'KE', ProductionPlace: 'plot-polygon' },
      { ProducerCountry: 'KE', ProductionPlace: 'plot-point', Area: 1.2346 },
      { ProducerCountry: 'KE', ProductionPlace: 'plot-unknown-area' },
    ]);
    expect(parsed.features[1]?.geometry.coordinates).toEqual([37.5, -0.1]);
  });

  it('refuses coordinates with fewer than 6 decimal places', () => {
    const problems = validateEudrGeoJson(fileOf({ type: 'Point', coordinates: [36.95, -0.42] }));
    expect(problems).toEqual(['2 coordinates have fewer than 6 decimal places, such as 36.95']);
  });

  it('refuses a point that declares more than 4 ha', () => {
    const point = '{"type":"Point","coordinates":[36.950000,-0.420000]}';
    const text = `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":${point},"properties":{"Area":4.5}}]}`;
    expect(validateEudrGeoJson(text)).toEqual(['Feature 1: plots over 4 ha must be polygons']);
  });

  it.each([
    [{ productionplace: 'x' }, 'must be written ProductionPlace'],
    [{ ProducerCountry: 'Kenya' }, 'ISO 3166-1'],
    [{ Area: '3' }, 'Area must be a number'],
  ])('refuses the properties %j', (properties, problem) => {
    const text = fileOf({ type: 'Point', coordinates: [36.950001, -0.420001] }, properties);
    expect(validateEudrGeoJson(text).join(' ')).toContain(problem);
  });

  it('refuses files that aren’t a FeatureCollection or are too large', () => {
    expect(validateEudrGeoJson('{')).toEqual(['The file is not valid JSON']);
    expect(validateEudrGeoJson('{"type":"Feature"}')).toEqual([
      'The file must be a GeoJSON FeatureCollection',
    ]);
    const padding = ' '.repeat(EUDR_MAX_BYTES);
    expect(validateEudrGeoJson(`${file}${padding}`).join(' ')).toContain('over the 25 MB limit');
  });
});
