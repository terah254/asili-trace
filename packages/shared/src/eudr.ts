import { ringCrossesItself, type LonLat } from './geo.js';

/** See the note in hedera.ts. */
const TextEncoderLike = (
  globalThis as unknown as { TextEncoder: new () => { encode(text: string): Uint8Array } }
).TextEncoder;

// The EUDR GeoJSON export (SPEC section 7.7), following the European Commission's "EUDR GeoJSON
// File Description" (EUDR Information System, Operator API Reference, updated 17 August 2026):
// https://eudr.webcloud.ec.europa.eu/tracesnt/help/eudr-documentation/operator/geojson-description.html
// It also follows RFC 7946, which the file description builds on.

/** The EUDR system truncates coordinates to 6 decimal places, so the export rounds to exactly 6. */
export const EUDR_DECIMALS = 6;
/** The size limit for a due diligence statement's GeoJSON. "25 Mb", read as 25,000,000 bytes. */
export const EUDR_MAX_BYTES = 25_000_000;
/** Plots larger than this many hectares must be polygons (SPEC section 7.7). */
export const EUDR_POINT_MAX_HA = 4;
/** ISO 3166-1 alpha-2. Every plot this platform records is in Kenya. */
export const EUDR_PRODUCER_COUNTRY = 'KE';

/** The geometries this export writes. The file description also allows multi-part ones. */
export type EudrGeometry =
  | { readonly type: 'Point'; readonly coordinates: LonLat }
  | { readonly type: 'Polygon'; readonly coordinates: readonly [readonly LonLat[]] };

export interface EudrFeatureInput {
  readonly plotId: string;
  readonly geometry: EudrGeometry;
  /** Known for points that stand in for a polygon. The EUDR system takes 4 ha if it's missing. */
  readonly pointAreaHa?: number | null;
}

/** The plot geometry as stored: a point, or a polygon with an outer ring and maybe holes. */
export type SourceGeometry =
  | { readonly type: 'Point'; readonly coordinates: readonly number[] }
  | { readonly type: 'Polygon'; readonly coordinates: readonly (readonly (readonly number[])[])[] };

const round = (value: number): number => {
  const rounded = Number(value.toFixed(EUDR_DECIMALS));
  return Object.is(rounded, -0) ? 0 : rounded;
};

const roundPosition = (position: readonly number[]): LonLat => [
  round(position[0] ?? NaN),
  round(position[1] ?? NaN),
];

const samePosition = (a: LonLat | undefined, b: LonLat | undefined) =>
  a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];

/** Twice the ring's signed area in flat longitude and latitude: positive when counterclockwise. */
export function signedRingArea(ring: readonly LonLat[]): number {
  let total = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const [x1, y1] = ring[index] ?? [0, 0];
    const [x2, y2] = ring[index + 1] ?? [0, 0];
    total += x1 * y2 - x2 * y1;
  }
  return total;
}

/**
 * The geometry as the EUDR file needs it: positions rounded to 6 decimal places, and positions
 * that became the same as the one before removed. A polygon keeps only its outer ring, because
 * the EUDR system refuses holes, and is made counterclockwise (RFC 7946). Check the result with
 * `eudrGeometryProblems`, because rounding can spoil a very small or thin polygon.
 */
export function toEudrGeometry(geometry: SourceGeometry): {
  geometry: EudrGeometry;
  holesDropped: number;
} {
  if (geometry.type === 'Point') {
    return {
      geometry: { type: 'Point', coordinates: roundPosition(geometry.coordinates) },
      holesDropped: 0,
    };
  }
  const [outer = [], ...holes] = geometry.coordinates;
  const ring: LonLat[] = [];
  for (const position of outer.map(roundPosition)) {
    if (!samePosition(ring.at(-1), position)) ring.push(position);
  }
  if (signedRingArea(ring) < 0) ring.reverse();
  return { geometry: { type: 'Polygon', coordinates: [ring] }, holesDropped: holes.length };
}

const validPosition = (position: unknown): position is LonLat =>
  Array.isArray(position) &&
  position.length === 2 &&
  position.every((value) => typeof value === 'number' && Number.isFinite(value)) &&
  Math.abs(position[0] as number) <= 180 &&
  Math.abs(position[1] as number) <= 90;

/** Problems with one ring, against the file description's list of common errors. */
function ringProblems(ring: unknown): string[] {
  if (!Array.isArray(ring) || !ring.every(validPosition)) {
    return ['Positions must be [longitude, latitude] within ±180 and ±90'];
  }
  const positions = ring as LonLat[];
  if (positions.length < 4) return ['A polygon needs at least 4 positions'];
  const problems: string[] = [];
  if (!samePosition(positions[0], positions.at(-1))) {
    problems.push('The polygon is open: its first and last positions differ');
  }
  if (
    positions.some((position, index) => index > 0 && samePosition(positions[index - 1], position))
  ) {
    problems.push('The polygon repeats a position');
  }
  const area = signedRingArea(positions);
  if (area === 0) {
    problems.push('The polygon is a straight line');
  } else if (area < 0) {
    problems.push('The polygon is clockwise. RFC 7946 needs outer rings counterclockwise');
  }
  if (ringCrossesItself(positions)) problems.push('The polygon crosses or touches itself');
  return problems;
}

/** Problems that would make the EUDR system refuse the geometry, or an empty list. */
export function eudrGeometryProblems(geometry: unknown): string[] {
  if (typeof geometry !== 'object' || geometry === null) return ['The geometry is missing'];
  const { type, coordinates } = geometry as { type?: unknown; coordinates?: unknown };
  switch (type) {
    case 'Point':
      return validPosition(coordinates)
        ? []
        : ['Positions must be [longitude, latitude] within ±180 and ±90'];
    case 'MultiPoint':
      return Array.isArray(coordinates) &&
        coordinates.length > 0 &&
        coordinates.every(validPosition)
        ? []
        : ['Positions must be [longitude, latitude] within ±180 and ±90'];
    case 'Polygon':
      if (!Array.isArray(coordinates) || coordinates.length !== 1) {
        return ['A polygon must have exactly one ring. The EUDR system refuses holes'];
      }
      return ringProblems(coordinates[0]);
    case 'MultiPolygon':
      if (!Array.isArray(coordinates) || coordinates.length === 0) {
        return ['A multipolygon needs at least one polygon'];
      }
      return coordinates.flatMap((polygon: unknown) =>
        Array.isArray(polygon) && polygon.length === 1
          ? ringProblems(polygon[0])
          : ['A polygon must have exactly one ring. The EUDR system refuses holes'],
      );
    default:
      return [`${String(type)} isn't a geometry type the EUDR system accepts`];
  }
}

/** The optional properties the file description lists. Others are ignored by the EUDR system. */
const KNOWN_PROPERTIES = ['ProducerName', 'ProducerCountry', 'ProductionPlace', 'Area'];

export interface EudrFeatureCollection {
  readonly type: 'FeatureCollection';
  readonly features: readonly {
    readonly type: 'Feature';
    readonly geometry: EudrGeometry;
    readonly properties: {
      readonly ProducerCountry: string;
      readonly ProductionPlace: string;
      readonly Area?: number;
    };
  }[];
}

/**
 * A FeatureCollection with one feature per plot. ProductionPlace is the plot's ID. ProducerName is
 * left out: it's a person's name, and the file description makes it optional.
 */
export function buildEudrFeatureCollection(
  plots: readonly EudrFeatureInput[],
): EudrFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: plots.map(({ plotId, geometry, pointAreaHa }) => ({
      type: 'Feature',
      geometry,
      properties: {
        ProducerCountry: EUDR_PRODUCER_COUNTRY,
        ProductionPlace: plotId,
        ...(geometry.type === 'Point' && pointAreaHa != null
          ? { Area: Number(pointAreaHa.toFixed(4)) }
          : {}),
      },
    })),
  };
}

const coordinatesText = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(coordinatesText).join(',')}]`
    : (value as number).toFixed(EUDR_DECIMALS);

/**
 * The file's text. Coordinates are written with exactly 6 decimal places, so even 36.5 is written
 * 36.500000 (still a JSON number). One feature per line.
 */
export function serializeEudrGeoJson(collection: EudrFeatureCollection): string {
  const features = collection.features.map(
    (feature) =>
      `{"type":"Feature","geometry":{"type":${JSON.stringify(feature.geometry.type)},` +
      `"coordinates":${coordinatesText(feature.geometry.coordinates)}},` +
      `"properties":${JSON.stringify(feature.properties)}}`,
  );
  return `{"type":"FeatureCollection","features":[\n${features.join(',\n')}\n]}\n`;
}

/** Every number written inside a "coordinates" member, as it appears in the text. */
function coordinateTokens(text: string): string[] {
  const tokens: string[] = [];
  const member = /"coordinates"\s*:\s*/g;
  for (let match = member.exec(text); match; match = member.exec(text)) {
    let depth = 0;
    let index = match.index + match[0].length;
    const start = index;
    do {
      const char = text[index];
      if (char === '[') depth += 1;
      else if (char === ']') depth -= 1;
      index += 1;
    } while (depth > 0 && index < text.length);
    tokens.push(...(text.slice(start, index).match(/-?[\d.eE+-]+/g) ?? []));
  }
  return tokens;
}

/**
 * Checks a file against the EUDR GeoJSON file description and SPEC section 7.7. Returns the
 * problems found, or an empty list.
 */
export function validateEudrGeoJson(text: string): string[] {
  const problems: string[] = [];
  const bytes = new TextEncoderLike().encode(text).length;
  if (bytes > EUDR_MAX_BYTES) problems.push(`The file is ${bytes} bytes, over the 25 MB limit`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [...problems, 'The file is not valid JSON'];
  }
  const collection = parsed as { type?: unknown; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    return [...problems, 'The file must be a GeoJSON FeatureCollection'];
  }
  if (collection.features.length === 0) problems.push('The file has no features');

  collection.features.forEach((value: unknown, index) => {
    const feature = (value ?? {}) as { type?: unknown; geometry?: unknown; properties?: unknown };
    const at = `Feature ${index + 1}`;
    if (feature.type !== 'Feature') problems.push(`${at}: its type must be Feature`);
    for (const problem of eudrGeometryProblems(feature.geometry))
      problems.push(`${at}: ${problem}`);

    const properties = (feature.properties ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(properties)) {
      const known = KNOWN_PROPERTIES.find((name) => name.toLowerCase() === key.toLowerCase());
      if (known && known !== key)
        problems.push(`${at}: the property ${key} must be written ${known}`);
    }
    const { ProducerCountry: country, Area: area } = properties;
    if (country !== undefined && (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country))) {
      problems.push(`${at}: ProducerCountry must be an ISO 3166-1 alpha-2 code`);
    }
    if (area !== undefined && (typeof area !== 'number' || !(area >= 0))) {
      problems.push(`${at}: Area must be a number of hectares, not text`);
    }
    const type = (feature.geometry as { type?: unknown } | undefined)?.type;
    if (typeof area === 'number' && area > EUDR_POINT_MAX_HA && type !== 'Polygon') {
      problems.push(`${at}: plots over ${EUDR_POINT_MAX_HA} ha must be polygons`);
    }
  });

  const short = coordinateTokens(text).filter((token) => !/^-?\d+\.\d{6,}$/.test(token));
  if (short.length > 0) {
    problems.push(
      `${short.length} coordinates have fewer than ${EUDR_DECIMALS} decimal places, such as ${short[0]}`,
    );
  }
  return problems;
}
