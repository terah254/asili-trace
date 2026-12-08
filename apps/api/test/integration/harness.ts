import { randomInt } from 'node:crypto';
import { distanceM, type OrganisationType, type UserRole } from '@asili-trace/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { inject } from 'vitest';
import { buildApp, type AppServices } from '../../src/app.js';
import { signAccessToken } from '../../src/auth/access.js';
import { hashSecret } from '../../src/auth/secrets.js';
import type { Config, Environment } from '../../src/config.js';
import { createDb, type Db } from '../../src/db.js';
import { Privacy } from '../../src/privacy.js';
import { testConfig } from '../support.js';
// Loads the types of the values that global-setup.ts provides to tests.
import type {} from './global-setup.js';

// All names, phone numbers, IDs and places in these tests are made up.

export const PASSWORD = 'synthetic password';
export const PIN = '482913';
export const CONSENT_TEXT = 'draft-0-en';

/** A signed-in test user. */
export interface TestUser {
  id: string;
  organisationId: string | null;
  token: string;
}

export interface TestFarmer {
  id: string;
  memberNumber: string;
}

let counter = 0;
/** A value that no other test uses, because the tests share one database. */
export const unique = (prefix: string) => `${prefix}-${uuidv7()}-${(counter += 1)}`;

/** A random phone number in the valid format. It isn't tied to any real person. */
export const randomPhone = () => `+2547${randomInt(10_000_000, 100_000_000)}`;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Runs the real API against the test database, without opening a port. */
export class Harness {
  private constructor(
    readonly app: FastifyInstance,
    readonly db: Db,
    readonly config: Config,
    readonly privacy: Privacy,
  ) {}

  static async start(overrides: Environment = {}, services: AppServices = {}): Promise<Harness> {
    const config = testConfig({
      ...inject('keys'),
      ...overrides,
      DATABASE_URL: inject('databaseUrl'),
    });
    const db = createDb(config.DATABASE_URL);
    return new Harness(await buildApp(config, db, services), db, config, new Privacy(config));
  }

  async stop(): Promise<void> {
    await this.app.close();
    await this.db.$disconnect();
  }

  /**
   * Makes a request. A 503 "busy" response is tried again, as real clients do. Test files run at
   * the same time, and some hold the shared plot lock on purpose. Tests of the 503 itself pass
   * `retryBusy: false`.
   */
  async call(
    user: Pick<TestUser, 'token'> | null,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
    { retryBusy = true }: { retryBusy?: boolean } = {},
  ): Promise<LightMyRequestResponse> {
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.app.inject({
        method,
        url,
        headers: { ...headers, ...(user ? { authorization: `Bearer ${user.token}` } : {}) },
        ...(payload ? { payload } : {}),
      });
      const busy = response.statusCode === 503 && response.json<BusyBody>().error?.code === 'busy';
      if (!busy || !retryBusy || attempt === 10) return response;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  /** Makes a request that must succeed, and returns its JSON. */
  async ok<T>(
    user: TestUser,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    payload?: object,
  ): Promise<T> {
    const response = await this.call(user, method, url, payload);
    if (response.statusCode >= 300) {
      throw new Error(`${method} ${url} returned ${response.statusCode}: ${response.body}`);
    }
    return response.json<T>();
  }

  async organisation(type: OrganisationType = 'cooperative'): Promise<string> {
    const { id } = await this.db.organisation.create({
      data: { id: uuidv7(), type, name: unique('Synthetic organisation'), county: 'Nyeri' },
    });
    return id;
  }

  /** Adds a user straight to the database and starts a session for them. */
  async user(role: UserRole, organisationId: string | null): Promise<TestUser & { email: string }> {
    const id = uuidv7();
    const email = `${id}@example.test`;
    await this.db.user.create({
      data: {
        id,
        role,
        organisationId,
        name: 'Synthetic User',
        ...(role === 'clerk'
          ? { pinHash: await hashSecret(PIN) }
          : { email, passwordHash: await hashSecret(PASSWORD) }),
      },
    });
    const session = await this.db.session.create({
      data: { id: uuidv7(), userId: id, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    const token = await signAccessToken(this.config, id, session.id);
    return { id, organisationId, token, email };
  }

  farmerInput(overrides: object = {}) {
    return {
      memberNumber: unique('M'),
      fullName: 'Synthetic Farmer',
      consent: { textVersion: CONSENT_TEXT, channel: 'in_person', givenAt: minutesAgo(10) },
      ...overrides,
    };
  }

  farmer(staff: TestUser, overrides: object = {}): Promise<TestFarmer> {
    return this.ok<TestFarmer>(staff, 'POST', '/farmers', this.farmerInput(overrides));
  }

  /** A walked plot by default. Walks get a believable track unless one is given. */
  plotInput(overrides: Record<string, unknown> = {}) {
    const input: Record<string, unknown> = {
      crop: 'coffee',
      captureMethod: 'walked_polygon',
      geometry: squarePlot(randomPlace(), 100),
      gpsAccuracyM: 4.8321,
      mockedLocation: false,
      capturedAt: minutesAgo(5),
      ...overrides,
    };
    if (input.captureMethod === 'walked_polygon' && !('track' in overrides)) {
      const geometry = input.geometry as { coordinates: Position[][] };
      input.track = walkTrack(geometry.coordinates[0] ?? [], input.gpsAccuracyM as number);
    }
    return input;
  }

  plot(
    staff: TestUser,
    farmer: TestFarmer,
    overrides: Record<string, unknown> = {},
  ): Promise<PlotBody> {
    return this.ok<PlotBody>(
      staff,
      'POST',
      `/farmers/${farmer.id}/plots`,
      this.plotInput(overrides),
    );
  }

  deliveryInput(farmer: TestFarmer, plot: { id: string }, overrides: object = {}) {
    return {
      farmerId: farmer.id,
      plotId: plot.id,
      crop: 'coffee',
      weightKg: '12.5',
      grade: 'Synthetic grade',
      deliveredAt: minutesAgo(1),
      collectionPoint: 'Synthetic station',
      ...overrides,
    };
  }
}

interface BusyBody {
  error?: { code?: string };
}

export interface PlotBody {
  id: string;
  geometry: { type: string; coordinates: Position[][] };
  areaHa: string | null;
  gpsAccuracyM: string | null;
  captureDeviceId: string | null;
  status: string;
  flags: { rule: string; severity: string; message: string; relatedIds?: string[] }[];
}

export type Position = [longitude: number, latitude: number];

/** A random place, so plots in different tests don't overlap. */
export const randomPlace = (): Position => [
  randomInt(-170_000_000, 170_000_000) / 1e6,
  randomInt(-60_000_000, 60_000_000) / 1e6,
];

/**
 * Moves a position by a distance in metres, using the standard formulas for the WGS 84 ellipsoid
 * (its radius of curvature north-south and east-west). It doesn't use PostGIS, so it can check
 * PostGIS's results. At these distances the error is far below 1%.
 */
export function offset([longitude, latitude]: Position, eastM: number, northM: number): Position {
  const a = 6_378_137;
  const f = 1 / 298.257223563;
  const e2 = f * (2 - f);
  const radians = (latitude * Math.PI) / 180;
  const w = Math.sqrt(1 - e2 * Math.sin(radians) ** 2);
  const northRadius = (a * (1 - e2)) / w ** 3;
  const eastRadius = a / w;
  return [
    longitude + (eastM / (eastRadius * Math.cos(radians))) * (180 / Math.PI),
    latitude + (northM / northRadius) * (180 / Math.PI),
  ];
}

/** A rectangle with a known area, centred on a position. */
export function rectanglePlot(centre: Position, widthM: number, heightM: number) {
  const corner = (x: number, y: number) => offset(centre, (x * widthM) / 2, (y * heightM) / 2);
  return {
    type: 'Polygon',
    coordinates: [[corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)]],
  };
}

export const squarePlot = (centre: Position, sideM: number) => rectanglePlot(centre, sideM, sideM);

/**
 * Times and accuracy for each point of a walked ring, except the closing one. The walk is at
 * 1 m/s and ends 5 minutes ago, so it never trips the walking-speed check.
 */
export function walkTrack(ring: Position[], accuracyM: number, metresPerSecond = 1) {
  const points = ring.slice(0, -1);
  const seconds = [0];
  for (let index = 1; index < points.length; index += 1) {
    const step = distanceM(points[index - 1] ?? [0, 0], points[index] ?? [0, 0]);
    seconds.push((seconds[index - 1] ?? 0) + Math.max(1, Math.ceil(step / metresPerSecond)));
  }
  const end = Date.now() - 5 * 60_000;
  const total = seconds.at(-1) ?? 0;
  return seconds.map((s) => ({ at: end - (total - s) * 1000, accuracyM }));
}
