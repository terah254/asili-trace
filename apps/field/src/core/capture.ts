import {
  MAX_POLYGON_POSITIONS,
  distanceM,
  polygonAreaHa,
  ringCrossesItself,
  type LonLat,
  type TrackPoint,
} from '@asili-trace/shared';

/** The parts of expo-location's LocationObject that capture uses. */
export interface LocationSample {
  readonly coords: {
    readonly latitude: number;
    readonly longitude: number;
    readonly accuracy: number | null;
  };
  /** Android and iOS set this when the location is fake. */
  readonly mocked?: boolean;
  /** Milliseconds since 1970. */
  readonly timestamp: number;
}

export class CaptureError extends Error {
  override readonly name = 'CaptureError';

  constructor(
    readonly code:
      | 'mocked_location'
      | 'no_accuracy'
      | 'too_few_points'
      | 'crosses_itself'
      | 'too_many_points'
      | 'walk_abandoned',
  ) {
    super(code);
  }
}

/**
 * Refuses a fake location. The app never saves or sends one. The server also rejects any plot that
 * says it came from a mocked location.
 */
function checkSample(sample: LocationSample): { position: LonLat; accuracyM: number } {
  if (sample.mocked === true) throw new CaptureError('mocked_location');
  if (sample.coords.accuracy === null) throw new CaptureError('no_accuracy');
  return {
    position: [sample.coords.longitude, sample.coords.latitude],
    accuracyM: sample.coords.accuracy,
  };
}

export interface PointCapture {
  readonly captureMethod: 'point';
  readonly geometry: { readonly type: 'Point'; readonly coordinates: LonLat };
  readonly gpsAccuracyM: number;
  readonly mockedLocation: false;
  readonly capturedAt: string;
}

export function capturePoint(sample: LocationSample): PointCapture {
  const { position, accuracyM } = checkSample(sample);
  return {
    captureMethod: 'point',
    geometry: { type: 'Point', coordinates: position },
    gpsAccuracyM: accuracyM,
    mockedLocation: false,
    capturedAt: new Date(sample.timestamp).toISOString(),
  };
}

export interface WalkCapture {
  readonly captureMethod: 'walked_polygon';
  readonly geometry: { readonly type: 'Polygon'; readonly coordinates: LonLat[][] };
  readonly track: TrackPoint[];
  readonly gpsAccuracyM: number;
  readonly mockedLocation: false;
  readonly capturedAt: string;
}

/**
 * Records a boundary while the clerk walks around it. A new point is only kept once the phone
 * has moved further than its own accuracy, so standing still doesn't add points. A single fake
 * location abandons the whole walk.
 */
export class WalkRecorder {
  readonly #positions: LonLat[] = [];
  readonly #track: TrackPoint[] = [];
  #abandoned = false;

  /** Adds a location. Throws if it's fake, and the walk can't be used after that. */
  add(sample: LocationSample): void {
    if (this.#abandoned) throw new CaptureError('walk_abandoned');
    let checked;
    try {
      checked = checkSample(sample);
    } catch (error) {
      if (error instanceof CaptureError && error.code === 'mocked_location') this.#abandoned = true;
      throw error;
    }

    const previous = this.#positions.at(-1);
    const previousPoint = this.#track.at(-1);
    if (previous && previousPoint) {
      const moved = distanceM(previous, checked.position);
      if (moved <= Math.max(checked.accuracyM, previousPoint.accuracyM, 2)) return;
      if (sample.timestamp <= previousPoint.at) return;
    }
    // One place is left for the point that closes the ring.
    if (this.#positions.length >= MAX_POLYGON_POSITIONS - 1) {
      throw new CaptureError('too_many_points');
    }
    this.#positions.push(checked.position);
    this.#track.push({ at: sample.timestamp, accuracyM: checked.accuracyM });
  }

  get pointCount(): number {
    return this.#positions.length;
  }

  get abandoned(): boolean {
    return this.#abandoned;
  }

  /** The points so far, for drawing the shape while walking. */
  get positions(): readonly LonLat[] {
    return this.#positions;
  }

  /** The area so far, as if the walk ended now. For display only. */
  get areaHa(): number {
    return this.#positions.length < 3 ? 0 : polygonAreaHa([this.#ring()]);
  }

  /** Closes the boundary. Refuses a shape the server would refuse. */
  finish(): WalkCapture {
    if (this.#abandoned) throw new CaptureError('walk_abandoned');
    if (this.#positions.length < 3) throw new CaptureError('too_few_points');
    const ring = this.#ring();
    if (ringCrossesItself(ring)) throw new CaptureError('crosses_itself');
    return {
      captureMethod: 'walked_polygon',
      geometry: { type: 'Polygon', coordinates: [ring] },
      track: [...this.#track],
      gpsAccuracyM: Math.max(...this.#track.map(({ accuracyM }) => accuracyM)),
      mockedLocation: false,
      capturedAt: new Date(this.#track.at(-1)?.at ?? 0).toISOString(),
    };
  }

  #ring(): LonLat[] {
    const first = this.#positions[0];
    return first ? [...this.#positions, first] : [];
  }
}
