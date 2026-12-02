import { describe, expect, it } from 'vitest';
import {
  distanceM,
  fastestWalkingSpeed,
  polygonAreaHa,
  ringAreaM2,
  ringCrossesItself,
  uuidv7,
  type LonLat,
} from '../src/index.js';

/** Degrees per metre at the equator on the sphere these functions use. */
const DEGREES_PER_M = 180 / (Math.PI * 6_371_008.8);

/** A square near the equator, `sideM` metres wide. */
const square = (sideM: number, [lon, lat]: LonLat = [36.95, -0.42]): LonLat[] => {
  const d = sideM * DEGREES_PER_M;
  const dLon = d / Math.cos((lat * Math.PI) / 180);
  return [
    [lon, lat],
    [lon + dLon, lat],
    [lon + dLon, lat + d],
    [lon, lat + d],
    [lon, lat],
  ];
};

describe('distanceM', () => {
  it('matches a known distance: one degree of latitude is about 111.2 km', () => {
    expect(distanceM([0, 0], [0, 1])).toBeCloseTo(111_195, -1);
    expect(distanceM([36.95, -0.42], [36.95, -0.42])).toBe(0);
  });
});

describe('ringAreaM2 and polygonAreaHa', () => {
  it('is within 1% for squares in Kenya', () => {
    for (const side of [10, 100, 300]) {
      const area = ringAreaM2(square(side));
      expect(Math.abs(area / (side * side) - 1)).toBeLessThan(0.01);
    }
  });

  it('does not depend on the direction of the ring', () => {
    const ring = square(100);
    expect(ringAreaM2(ring.toReversed())).toBeCloseTo(ringAreaM2(ring), 6);
  });

  it('subtracts holes', () => {
    const outer = square(200, [36.95, -0.42]);
    const hole = square(100, [36.9505, -0.4195]);
    expect(polygonAreaHa([outer, hole])).toBeCloseTo(3, 1);
  });
});

describe('ringCrossesItself', () => {
  it('accepts simple rings, including concave ones', () => {
    expect(ringCrossesItself(square(100))).toBe(false);
    const concave: LonLat[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [2, 1],
      [0, 4],
      [0, 0],
    ];
    expect(ringCrossesItself(concave)).toBe(false);
  });

  it('finds a bow tie', () => {
    const [a, b, c, d] = square(100) as [LonLat, LonLat, LonLat, LonLat];
    expect(ringCrossesItself([a, c, b, d, a])).toBe(true);
  });

  it('finds an edge that doubles back on the one before it', () => {
    expect(
      ringCrossesItself([
        [0, 0],
        [2, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ]),
    ).toBe(true);
  });

  it('finds a point that touches another edge', () => {
    expect(
      ringCrossesItself([
        [0, 0],
        [4, 0],
        [4, 4],
        [2, 0],
        [0, 4],
        [0, 0],
      ]),
    ).toBe(true);
  });
});

describe('fastestWalkingSpeed', () => {
  // 0.0001° of latitude is about 11.1 m.
  const line: LonLat[] = [
    [36.95, -0.42],
    [36.95, -0.4199],
    [36.95, -0.4198],
  ];
  const track = (seconds: number[], accuracyM = 0) =>
    seconds.map((s) => ({ at: 1_800_000_000_000 + s * 1000, accuracyM }));

  it('measures a normal walk', () => {
    expect(fastestWalkingSpeed(line, track([0, 10, 20]))).toBeCloseTo(1.11, 2);
  });

  it('ignores movement within the GPS accuracy', () => {
    expect(fastestWalkingSpeed(line, track([0, 1, 2], 6))).toBe(0);
  });

  it('reports the fastest segment', () => {
    expect(fastestWalkingSpeed(line, track([0, 10, 11]))).toBeCloseTo(11.1, 1);
  });

  it('treats two places at the same moment as impossible', () => {
    expect(fastestWalkingSpeed(line, track([0, 10, 10]))).toBe(Infinity);
  });
});

describe('uuidv7', () => {
  it('puts the time first and sets the version and variant', () => {
    const id = uuidv7(new Uint8Array(10).fill(0xff), 0x0193_9c5e_7a00);
    expect(id).toBe('01939c5e-7a00-7fff-bfff-ffffffffffff');
  });

  it('sorts by time', () => {
    const random = new Uint8Array(10);
    expect(uuidv7(random, 1000) < uuidv7(random, 1001)).toBe(true);
  });

  it('refuses too few random bytes or an impossible time', () => {
    expect(() => uuidv7(new Uint8Array(9))).toThrow(RangeError);
    expect(() => uuidv7(new Uint8Array(10), -1)).toThrow(RangeError);
  });
});
