/** Longitude then latitude, in WGS 84 degrees. */
export type LonLat = readonly [longitude: number, latitude: number];

/** One point of a walked boundary: when it was recorded, and how accurate the phone said it was. */
export interface TrackPoint {
  /** Milliseconds since 1970 (UTC). */
  readonly at: number;
  readonly accuracyM: number;
}

// The mean radius of the Earth (IUGG). These functions are for checks and live display on the
// phone. The API stores PostGIS's ellipsoidal area, which is more accurate.
const EARTH_RADIUS_M = 6_371_008.8;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres. Within about 0.5% of the true distance on the ellipsoid. */
export function distanceM([lon1, lat1]: LonLat, [lon2, lat2]: LonLat): number {
  const h =
    Math.sin(radians(lat2 - lat1) / 2) ** 2 +
    Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The fastest speed, in metres per second, that the walk between two consecutive points needed.
 * Each distance is first reduced by both points' GPS accuracy, so normal GPS drift doesn't count
 * as movement. The segment that closes the ring isn't included, because it has no time of its own.
 * Points recorded at the same moment but in different places give Infinity.
 */
export function fastestWalkingSpeed(
  positions: readonly LonLat[],
  track: readonly TrackPoint[],
): number {
  let fastest = 0;
  for (let index = 1; index < track.length; index += 1) {
    const [from, to] = [positions[index - 1], positions[index]];
    const [start, end] = [track[index - 1], track[index]];
    if (!from || !to || !start || !end) break;

    const distance = Math.max(0, distanceM(from, to) - start.accuracyM - end.accuracyM);
    const seconds = (end.at - start.at) / 1000;
    const speed = distance === 0 ? 0 : seconds > 0 ? distance / seconds : Infinity;
    fastest = Math.max(fastest, speed);
  }
  return fastest;
}

/**
 * Area of a closed ring in square metres, on a sphere (Chamberlain and Duquette, 2007). For live
 * display only. For plots in Kenya, this is within about 0.5% of PostGIS's ellipsoidal area.
 */
export function ringAreaM2(ring: readonly LonLat[]): number {
  let total = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const [lon1, lat1] = ring[index] ?? [0, 0];
    const [lon2, lat2] = ring[index + 1] ?? [0, 0];
    total += radians(lon2 - lon1) * (2 + Math.sin(radians(lat1)) + Math.sin(radians(lat2)));
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/** Area of a polygon in hectares: the outer ring minus any holes. */
export function polygonAreaHa(rings: readonly (readonly LonLat[])[]): number {
  const [outer = [], ...holes] = rings;
  const holeArea = holes.reduce((sum, hole) => sum + ringAreaM2(hole), 0);
  return Math.max(0, ringAreaM2(outer) - holeArea) / 10_000;
}

/**
 * True if any two edges of a closed ring cross or overlap. Edges that only share an end point
 * don't count. Uses longitude and latitude as flat coordinates, which is fine at plot scale.
 * Checks every pair of edges, so it's only for rings of up to a few hundred points.
 */
export function ringCrossesItself(ring: readonly LonLat[]): boolean {
  const edges = ring.length - 1;
  for (let i = 0; i < edges; i += 1) {
    for (let j = i + 1; j < edges; j += 1) {
      // Neighbouring edges share an end point, including the last and first edges.
      const neighbours = j === i + 1 || (i === 0 && j === edges - 1);
      const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
      if (!a || !b || !c || !d) continue;
      if (neighbours ? overlapsAlong(a, b, c, d) : segmentsTouch(a, b, c, d)) return true;
    }
  }
  return false;
}

/** Which side of the line from a to b the point c is on: positive, negative or 0 (on the line). */
function side(a: LonLat, b: LonLat, c: LonLat): number {
  return Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
}

function withinBox(a: LonLat, b: LonLat, c: LonLat): boolean {
  return (
    Math.min(a[0], b[0]) <= c[0] &&
    c[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= c[1] &&
    c[1] <= Math.max(a[1], b[1])
  );
}

function segmentsTouch(a: LonLat, b: LonLat, c: LonLat, d: LonLat): boolean {
  const [s1, s2, s3, s4] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
  if (s1 !== s2 && s3 !== s4 && s1 * s2 <= 0 && s3 * s4 <= 0) {
    if (s1 !== 0 || s2 !== 0) return true;
  }
  return (
    (s1 === 0 && withinBox(a, b, c)) ||
    (s2 === 0 && withinBox(a, b, d)) ||
    (s3 === 0 && withinBox(c, d, a)) ||
    (s4 === 0 && withinBox(c, d, b))
  );
}

/** Neighbouring edges are only a problem if one doubles back along the other. */
function overlapsAlong(a: LonLat, b: LonLat, c: LonLat, d: LonLat): boolean {
  // a-b and c-d share b = c (or d = a for the closing pair). They overlap if the far end of one
  // lies on the other, in the same line.
  const shared = b[0] === c[0] && b[1] === c[1] ? b : a;
  const [p, q] = shared === b ? [a, d] : [b, c];
  if (side(p, shared, q) !== 0) return false;
  // Same line: they overlap if both far ends are on the same side of the shared point.
  const dot = (p[0] - shared[0]) * (q[0] - shared[0]) + (p[1] - shared[1]) * (q[1] - shared[1]);
  return dot > 0;
}
