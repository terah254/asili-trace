import { createPlotSchema, MAX_POLYGON_POSITIONS } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lockForCheck, type Tx } from '../../src/db.js';
import { isTimeout } from '../../src/errors.js';
import { createPlot } from '../../src/plots.js';
import {
  Harness,
  offset,
  randomPhone,
  randomPlace,
  rectanglePlot,
  squarePlot,
  unique,
  type PlotBody,
  type Position,
  type TestUser,
  walkTrack,
} from './harness.js';

describe('plots', () => {
  let api: Harness;
  let clerk: TestUser;
  let otherClerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    clerk = await api.user('clerk', await api.organisation());
    otherClerk = await api.user('clerk', await api.organisation());
  });
  afterAll(() => api.stop());

  const actor = () => ({
    userId: clerk.id,
    role: 'clerk' as const,
    organisationId: clerk.organisationId,
    deviceId: null,
    sessionId: uuidv7(),
  });
  const source = () => ({ userId: clerk.id, deviceId: null, requestId: null });

  /**
   * Runs `save` and keeps its transaction open while `request` runs. Checks that the request waits
   * for the transaction, so the test doesn't rely on the two happening to collide.
   */
  async function saveDuring<T>(
    save: (tx: Tx) => Promise<void>,
    request: () => Promise<T>,
  ): Promise<T> {
    let finished = false;
    let pending: Promise<T> | undefined;
    await api.db.$transaction(async (tx) => {
      await save(tx);
      pending = request().finally(() => (finished = true));
      // Avoids an unhandled rejection if the check below fails first.
      pending.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(finished, 'the request should wait for the open transaction').toBe(false);
    });
    if (!pending) throw new Error('The request was not started');
    return pending;
  }

  const rules = (plot: PlotBody) => plot.flags.map(({ rule }) => rule);

  describe('area', () => {
    // The expected areas come from width x height, using WGS 84 ellipsoid formulas in the test
    // helper. PostGIS isn't used to calculate them.
    it.each<[string, Position, number, number]>([
      ['1 ha near the equator in Kenya', [36.95, -0.42], 100, 100],
      ['4.5 ha, above the EUDR polygon threshold', [37.65, -0.05], 150, 300],
      ['0.25 ha in southern Kenya', [39.2, -4.5], 50, 50],
      ['1 ha at 60° N, where a degree of longitude is half as long', [10, 60], 100, 100],
    ])('is within 1% for %s', async (_name, centre, width, height) => {
      const farmer = await api.farmer(clerk);
      const plot = await api.plot(clerk, farmer, {
        geometry: rectanglePlot(centre, width, height),
      });

      const expected = (width * height) / 10_000;
      expect(plot.areaHa).toMatch(/^\d+\.\d{4}$/);
      expect(Math.abs(Number(plot.areaHa) / expected - 1)).toBeLessThan(0.01);
    });

    it('subtracts holes', async () => {
      const centre = randomPlace();
      const outer = squarePlot(centre, 200).coordinates;
      const hole = squarePlot(centre, 100).coordinates;
      const plot = await api.plot(clerk, await api.farmer(clerk), {
        geometry: { type: 'Polygon', coordinates: [...outer, ...hole] },
      });
      expect(Number(plot.areaHa)).toBeCloseTo(3, 1);
    });

    it('is empty for a point', async () => {
      const plot = await api.plot(clerk, await api.farmer(clerk), {
        captureMethod: 'point',
        geometry: { type: 'Point', coordinates: randomPlace() },
      });
      expect(plot).toMatchObject({ areaHa: null, status: 'ok', flags: [] });
    });

    it('cannot be supplied by the client', async () => {
      const farmer = await api.farmer(clerk);
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ areaHa: '1.0000' }),
      );
      expect(response.statusCode).toBe(400);
    });
  });

  describe('geometry', () => {
    it('keeps coordinates to 9 decimal places and puts the outer ring in anticlockwise order', async () => {
      const square = squarePlot([36.123456789, -0.987654321], 100);
      const clockwise = { ...square, coordinates: [square.coordinates[0]?.toReversed() ?? []] };
      const farmer = await api.farmer(clerk);
      const created = await api.plot(clerk, farmer, { geometry: clockwise });

      expect(created.status).toBe('ok');
      const [ring = []] = created.geometry.coordinates;
      const rounded = (positions: Position[]) =>
        positions.map((position) => position.map((n) => Number(n.toFixed(9))).join()).sort();
      expect(ring.map((position) => position.join()).sort()).toEqual(
        rounded(square.coordinates[0] ?? []),
      );
      const signedArea = ring.slice(1).reduce((sum, [x, y], index) => {
        const [previousX = 0, previousY = 0] = ring[index] ?? [];
        return sum + (previousX * y - x * previousY);
      }, 0);
      expect(signedArea).toBeGreaterThan(0);

      expect(await api.ok<PlotBody>(clerk, 'GET', `/plots/${created.id}`)).toEqual(
        expect.objectContaining({ id: created.id, geometry: created.geometry }),
      );
    });

    it('refuses a boundary that crosses itself, without repeating its coordinates', async () => {
      const [a, b, c, d] = squarePlot(randomPlace(), 100).coordinates[0] ?? [];
      const farmer = await api.farmer(clerk);
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ geometry: { type: 'Polygon', coordinates: [[a, c, b, d, a]] } }),
      );

      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual({
        error: {
          code: 'invalid_geometry',
          message: 'The plot boundary is not valid: Self-intersection',
        },
      });
    });

    it('refuses a boundary with no area, such as a line', async () => {
      const start = randomPlace();
      const end = offset(start, 100, 0);
      const farmer = await api.farmer(clerk);
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ geometry: { type: 'Polygon', coordinates: [[start, end, end, start]] } }),
      );
      expect(response.json()).toMatchObject({ error: { code: 'invalid_geometry' } });
    });
  });

  describe('checks', () => {
    it('accepts a normal plot and rounds its GPS accuracy', async () => {
      const plot = await api.plot(clerk, await api.farmer(clerk));
      expect(plot).toMatchObject({ status: 'ok', flags: [], gpsAccuracyM: '4.83' });
    });

    it('flags areas outside the configured limits', async () => {
      const farmer = await api.farmer(clerk);
      const tooSmall = await api.plot(clerk, farmer, { geometry: squarePlot(randomPlace(), 5) });
      const tooLarge = await api.plot(clerk, farmer, { geometry: squarePlot(randomPlace(), 1000) });
      // Too small to show up in four decimal places, so its area is saved as 0.
      const zero = await api.plot(clerk, farmer, { geometry: squarePlot(randomPlace(), 0.1) });

      expect(tooSmall).toMatchObject({ status: 'flagged' });
      expect(rules(tooSmall)).toEqual(['area_too_small']);
      expect(tooLarge).toMatchObject({ status: 'flagged' });
      expect(rules(tooLarge)).toEqual(['area_too_large']);
      expect(zero).toMatchObject({ status: 'flagged', areaHa: '0.0000' });
      expect(rules(zero)).toEqual(['area_too_small']);
    });

    it('flags a polygon covering most of the Earth instead of failing', async () => {
      const ring: Position[] = [
        [-179, -89],
        [179, -89],
        [179, 89],
        [-179, 89],
        [-179, -89],
      ];
      // Admins can see all plots, but no one's plot should overlap this one, so it's deleted below.
      const farmer = await api.farmer(clerk);
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ geometry: { type: 'Polygon', coordinates: [ring] } }),
      );
      await api.db.plot.deleteMany({ where: { farmerId: farmer.id } });

      expect(response.statusCode).toBe(201);
      expect(rules(response.json<PlotBody>())).toContain('area_too_large');
    });

    it('flags a walk that needed an impossible speed', async () => {
      const geometry = squarePlot(randomPlace(), 100);
      const plot = await api.plot(clerk, await api.farmer(clerk), {
        geometry,
        track: walkTrack(geometry.coordinates[0] ?? [], 4.8321, 20),
      });
      expect(plot.status).toBe('flagged');
      expect(rules(plot)).toEqual(['impossible_walking_speed']);
    });

    it('allows fast-looking movement that is within the GPS accuracy', async () => {
      // 30 m in 2 s looks like 15 m/s, but two points accurate to 15 m could be in the same place.
      const geometry = squarePlot(randomPlace(), 30);
      const plot = await api.plot(clerk, await api.farmer(clerk), {
        geometry,
        gpsAccuracyM: 15,
        track: walkTrack(geometry.coordinates[0] ?? [], 15, 15),
      });
      expect(rules(plot)).toEqual([]);
    });

    it('refuses a walk recorded in the future', async () => {
      const geometry = squarePlot(randomPlace(), 100);
      const future = walkTrack(geometry.coordinates[0] ?? [], 4.8321).map((point) => ({
        ...point,
        at: point.at + 3_600_000,
      }));
      const farmer = await api.farmer(clerk);
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ geometry, track: future }),
      );
      expect(response.json()).toMatchObject({ error: { code: 'time_in_future' } });
    });

    it('flags poor GPS accuracy', async () => {
      const plot = await api.plot(clerk, await api.farmer(clerk), { gpsAccuracyM: 500 });
      expect(plot.status).toBe('flagged');
      expect(rules(plot)).toEqual(['gps_accuracy']);
    });

    it('rejects a mocked location, keeps a record of it, and refuses deliveries from it', async () => {
      const farmer = await api.farmer(clerk);
      const plot = await api.plot(clerk, farmer, { mockedLocation: true });
      expect(plot.status).toBe('rejected');
      expect(rules(plot)).toEqual(['mocked_location']);

      const response = await api.call(
        clerk,
        'POST',
        '/deliveries',
        api.deliveryInput(farmer, plot),
      );
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'plot_rejected' } });
    });

    it('uses the limits in the config table, which are all unconfirmed placeholders', async () => {
      const settings = await api.db.config.findMany({ orderBy: { key: 'asc' } });
      expect(settings.map(({ key }) => key)).toEqual([
        'anomaly.flag_threshold',
        'dispatch.received_tolerance',
        'gps.max_accuracy_m',
        'gps.max_walking_speed_mps',
        'macadamia.closure_windows',
        'mass_balance.max_ratio',
        'mass_balance.tolerance',
        'plot.max_area_ha',
        'plot.max_overlap_pct',
        'plot.min_area_ha',
        'quality.pass_marks',
        'season.start',
        'yield.max_kg_per_ha',
      ]);
      for (const setting of settings) {
        expect(setting.confirmedByPartner).toBe(false);
        expect(setting.description).toMatch(/^PLACEHOLDER\./);
      }
    });
  });

  describe('overlaps', () => {
    /** A 100 m square, moved east so it covers part of one centred at the same place. */
    const shifted = (centre: Position, eastM: number) => squarePlot(offset(centre, eastM, 0), 100);

    it("flags an overlap with another farmer's plot above the limit, and says which plot", async () => {
      const centre = randomPlace();
      const first = await api.plot(clerk, await api.farmer(clerk), {
        geometry: squarePlot(centre, 100),
      });
      const farmer = await api.farmer(clerk);

      const half = await api.plot(clerk, farmer, { geometry: shifted(centre, 50) });
      expect(half.status).toBe('flagged');
      expect(half.flags).toEqual([
        expect.objectContaining({
          rule: 'plot_overlap',
          severity: 'high',
          relatedIds: [first.id],
        }),
      ]);
    });

    it('accepts small overlaps, shared edges and overlaps between one farmer’s plots', async () => {
      const centre = randomPlace();
      const farmer = await api.farmer(clerk);
      await api.plot(clerk, farmer, { geometry: squarePlot(centre, 100) });
      const same = await api.plot(clerk, farmer, { geometry: squarePlot(centre, 100) });
      expect(same.status).toBe('ok');

      const neighbour = await api.farmer(clerk);
      const small = await api.plot(clerk, neighbour, { geometry: shifted(centre, 95) });
      expect(small.status).toBe('ok');

      const edge = squarePlot(randomPlace(), 100).coordinates[0] ?? [];
      const [a, b, c, d] = edge as [Position, Position, Position, Position];
      const east: Position[] = [b, offset(b, 100, 0), offset(c, 100, 0), c, b];
      await api.plot(clerk, farmer, {
        geometry: { type: 'Polygon', coordinates: [[a, b, c, d, a]] },
      });
      const touching = await api.plot(clerk, neighbour, {
        geometry: { type: 'Polygon', coordinates: [east] },
      });
      expect(touching.status).toBe('ok');
    });

    it('flags a small plot inside a large one, whichever was mapped first', async () => {
      const [centre1, centre2] = [randomPlace(), randomPlace()];
      const large = (centre: Position) => squarePlot(centre, 400);
      const small = (centre: Position) => squarePlot(centre, 50);

      await api.plot(clerk, await api.farmer(clerk), { geometry: large(centre1) });
      await api.plot(clerk, await api.farmer(clerk), { geometry: small(centre2) });
      const smallSecond = await api.plot(clerk, await api.farmer(clerk), {
        geometry: small(centre1),
      });
      const largeSecond = await api.plot(clerk, await api.farmer(clerk), {
        geometry: large(centre2),
      });
      expect(rules(smallSecond)).toEqual(['plot_overlap']);
      expect(rules(largeSecond)).toEqual(['plot_overlap']);
    });

    it('finds overlaps with other cooperatives, without revealing anything about their plots', async () => {
      const centre = randomPlace();
      const theirs = await api.plot(otherClerk, await api.farmer(otherClerk), {
        geometry: squarePlot(centre, 100),
      });
      const plot = await api.plot(clerk, await api.farmer(clerk), {
        geometry: squarePlot(centre, 100),
      });

      expect(plot.flags).toEqual([
        {
          rule: 'plot_overlap',
          severity: 'high',
          message: "This plot overlaps another farmer's plot by more than the limit",
          relatedIds: [],
        },
      ]);
      expect(JSON.stringify(plot)).not.toContain(theirs.id);
    });

    it('ignores rejected plots, and does not run the overlap check for mocked locations', async () => {
      const centre = randomPlace();
      const geometry = squarePlot(centre, 100);
      await api.plot(clerk, await api.farmer(clerk), { geometry, mockedLocation: true });
      const real = await api.plot(clerk, await api.farmer(clerk), { geometry });
      expect(real.status).toBe('ok');

      const mocked = await api.plot(clerk, await api.farmer(clerk), {
        geometry,
        mockedLocation: true,
      });
      expect(rules(mocked)).toEqual(['mocked_location']);
    });

    it('waits for another plot being saved, so overlaps saved at the same time are found', async () => {
      const geometry = squarePlot(randomPlace(), 100);
      const [first, second] = [await api.farmer(clerk), await api.farmer(clerk)];
      const plot = await saveDuring(
        async (tx) => {
          const input = createPlotSchema.parse(api.plotInput({ geometry }));
          const farmer = await tx.farmer.findUniqueOrThrow({ where: { id: first.id } });
          await createPlot(tx, api.privacy, actor(), source(), farmer, input);
        },
        () => api.plot(clerk, second, { geometry }),
      );
      expect(rules(plot)).toEqual(['plot_overlap']);
    });
  });

  describe('time limits', () => {
    // Two combs at right angles cross at the most places for their number of positions.
    const teeth = Math.floor((MAX_POLYGON_POSITIONS - 4) / 4);
    const size = 200;
    const comb = (place: Position, vertical: boolean) => {
      const at = (along: number, across: number): Position =>
        vertical ? offset(place, across, along) : offset(place, along, across);
      const ring: Position[] = [at(0, 0), at(size, 0)];
      for (let tooth = teeth - 1; tooth >= 0; tooth -= 1) {
        const [start, end] = [(tooth * size) / teeth, ((tooth + 0.5) * size) / teeth];
        ring.push(at(end, 10), at(end, size), at(start, size), at(start, 10));
      }
      return { type: 'Polygon', coordinates: [[...ring, at(0, 0)]] };
    };
    // Depending on exactly when the limit is reached, PostgreSQL reports 57014, or PostGIS reports a
    // GEOS interruption (XX000). Both shapes are also tested in test/errors.test.ts.
    it('treats a slow geometry check stopped by the database as a timeout', async () => {
      const place = randomPlace();
      const [a, b] = [comb(place, false), comb(place, true)].map((shape) => JSON.stringify(shape));
      const stopped = (query: (tx: Tx) => Promise<unknown>) =>
        api.db.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '100ms'`;
          return query(tx).then(
            () => null,
            (error: Error) => error,
          );
        });

      const sleeping = await stopped((tx) => tx.$queryRaw`SELECT pg_sleep(2)`);
      const geometry = await stopped(
        (tx) => tx.$queryRaw`
          SELECT ST_Area(ST_Intersection(ST_GeomFromGeoJSON(${a}), ST_GeomFromGeoJSON(${b})))`,
      );

      expect(sleeping && isTimeout(sleeping)).toBe(true);
      expect(geometry && isTimeout(geometry)).toBe(true);
      expect(isTimeout(new Error('something else'))).toBe(false);
    });

    it('stops slow queries and stuck transactions', async () => {
      const [limits] = await api.db.$queryRaw<unknown[]>`
        SELECT current_setting('statement_timeout') AS "query",
          current_setting('idle_in_transaction_session_timeout') AS "idle"`;
      expect(limits).toEqual({ query: '4s', idle: '10s' });
    });

    it('returns 503 and saves nothing if another save holds the lock for too long', async () => {
      const farmer = await api.farmer(clerk);
      const save = () =>
        api.call(
          clerk,
          'POST',
          `/farmers/${farmer.id}/plots`,
          api.plotInput(),
          {},
          {
            retryBusy: false,
          },
        );

      await api.db.$transaction(
        async (tx) => {
          await lockForCheck(tx, 'plots');
          const response = await save();
          expect(response.statusCode).toBe(503);
          expect(response.headers['retry-after']).toBe('5');
          expect(response.json()).toEqual({
            error: { code: 'busy', message: 'The system is busy. Please try again' },
          });
        },
        { timeout: 20_000 },
      );
      expect(await api.db.plot.count({ where: { farmerId: farmer.id } })).toBe(0);

      // Saving works again once the lock is released.
      expect((await save()).statusCode).toBe(201);
    });

    // Without load, the check took about 1.3 s. A slower or busy server may stop it instead.
    // Either is fine: the promise is that no request holds the shared lock for longer than the limit.
    it('never takes longer than the time limit, even for the most complex overlap allowed', async () => {
      const place = randomPlace();
      expect(comb(place, false).coordinates[0]?.length).toBeGreaterThan(MAX_POLYGON_POSITIONS - 5);

      await api.plot(clerk, await api.farmer(clerk), { geometry: comb(place, false) });
      const farmer = await api.farmer(clerk);
      const started = Date.now();
      const response = await api.call(
        clerk,
        'POST',
        `/farmers/${farmer.id}/plots`,
        api.plotInput({ geometry: comb(place, true) }),
        {},
        { retryBusy: false },
      );

      // The 4 s database limit, plus time for the other queries in the request.
      expect(Date.now() - started).toBeLessThan(6_000);
      if (response.statusCode === 201) {
        expect(rules(response.json<PlotBody>())).toEqual(['plot_overlap']);
      } else {
        expect(response.statusCode).toBe(503);
        expect(await api.db.plot.count({ where: { farmerId: farmer.id } })).toBe(0);
      }
    });
  });

  describe('deliveries', () => {
    it('keep the exact weight, and must match the plot and its crop', async () => {
      const farmer = await api.farmer(clerk);
      const plot = await api.plot(clerk, farmer);
      const post = (change: object) =>
        api.call(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot, change));

      const saved = await post({ weightKg: '999999999.999' });
      expect(saved.json()).toMatchObject({
        weightKg: '999999999.999',
        clerkId: clerk.id,
        receiptSmsStatus: 'not_sent',
      });
      expect((await post({ crop: 'macadamia' })).json()).toMatchObject({
        error: { code: 'wrong_crop' },
      });
      const neighbour = await api.farmer(clerk);
      expect((await post({ farmerId: neighbour.id })).json()).toMatchObject({
        error: { code: 'wrong_plot' },
      });
      const future = new Date(Date.now() + 3_600_000).toISOString();
      expect((await post({ deliveredAt: future })).json()).toMatchObject({
        error: { code: 'time_in_future' },
      });
    });
  });

  describe('duplicate farmers', () => {
    it('flags the same phone or national ID, including in another cooperative', async () => {
      const phone = randomPhone();
      const nationalId = unique('')
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 20);
      const first = await api.farmer(clerk, { phone, nationalId });
      const second = await api.ok<{ flags: { rule: string; message: string }[] }>(
        otherClerk,
        'POST',
        '/farmers',
        api.farmerInput({ phone, nationalId: nationalId.toUpperCase() }),
      );

      expect(second.flags).toEqual([
        expect.objectContaining({ rule: 'duplicate_phone', severity: 'medium', status: 'open' }),
        expect.objectContaining({ rule: 'duplicate_national_id', severity: 'high' }),
      ]);
      expect(JSON.stringify(second)).not.toContain(first.id);
    });

    it('flags a duplicate added by a correction, but not again for unrelated changes', async () => {
      const phone = randomPhone();
      await api.farmer(clerk, { phone });
      const farmer = await api.farmer(clerk);
      const patch = (body: object) =>
        api.ok<{ flags: unknown[] }>(clerk, 'PATCH', `/farmers/${farmer.id}`, body);

      expect((await patch({ phone })).flags).toHaveLength(1);
      expect((await patch({ gender: 'female' })).flags).toHaveLength(1);
    });

    it('waits for another farmer being saved, so duplicates saved at the same time are found', async () => {
      const phone = randomPhone();
      const farmer = await saveDuring(
        async (tx) => {
          await lockForCheck(tx, 'farmers');
          await tx.farmer.create({
            data: {
              id: uuidv7(),
              cooperativeId: clerk.organisationId ?? '',
              memberNumber: unique('M'),
              fullNameEncrypted: 'synthetic',
              phoneHmac: api.privacy.hmac(phone),
              createdById: clerk.id,
            },
          });
        },
        () =>
          api.ok<{ flags: { rule: string }[] }>(
            otherClerk,
            'POST',
            '/farmers',
            api.farmerInput({ phone }),
          ),
      );
      expect(farmer.flags.map(({ rule }) => rule)).toEqual(['duplicate_phone']);
    });
  });
});
