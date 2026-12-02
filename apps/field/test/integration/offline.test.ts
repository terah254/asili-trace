import { randomInt } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, PIN, type TestUser } from '../../../api/test/integration/harness';
import { ApiClient, type Fetch } from '../../src/core/api';
import { CaptureError, WalkRecorder } from '../../src/core/capture';
import type { SqlDatabase } from '../../src/core/database';
import { FieldRecords } from '../../src/core/records';
import { SyncEngine } from '../../src/core/sync';
import { memorySecrets, newId, sample, testDatabase } from '../support';

/**
 * A network the test controls. In airplane mode, every request fails before it leaves the phone.
 * `loseResponses` makes the server do the work but the response never arrive, which is the hard
 * case for "exactly once".
 */
class TestNetwork {
  online = true;
  loseResponses: (requestNumber: number) => boolean = () => false;
  requests = 0;
  replays = 0;

  readonly fetch: Fetch = async (url, init) => {
    if (!this.online) throw new TypeError('Network request failed');
    this.requests += 1;
    const response = await fetch(url, init);
    if (response.headers.get('idempotent-replayed') === 'true') this.replays += 1;
    if (this.loseResponses(this.requests)) {
      await response.text();
      throw new TypeError('The connection was lost');
    }
    return response;
  };
}

/** A phone with its own database and secrets, set up with a registered device. */
async function setUpPhone(api: Harness, manager: TestUser, clerk: TestUser, apiUrl: string) {
  const device = await api.ok<{ id: string; secret: string }>(manager, 'POST', '/devices', {
    userId: clerk.id,
    label: 'Synthetic phone',
  });
  const network = new TestNetwork();
  const db = await testDatabase();
  const client = new ApiClient(memorySecrets(), network.fetch);
  await client.register({ apiUrl, deviceId: device.id, deviceSecret: device.secret });
  await client.signIn(PIN);
  const engine = new SyncEngine(db, client);
  expect((await engine.sync({ download: true })).state).toBe('done');
  return { network, db, client, engine, records: new FieldRecords(db, newId), device };
}

/**
 * Walks a believable 1 ha square at a random place near the equator, like Kenya, so it doesn't
 * overlap other tests' plots. Further from the equator, 0.0009° of longitude covers less ground.
 */
function walkSquare() {
  const [lon, lat] = [randomInt(-170_000, 170_000) / 1000, randomInt(-3_000, 3_000) / 1000];
  const corners = [
    [lon, lat],
    [lon + 0.0009, lat],
    [lon + 0.0009, lat + 0.0009],
    [lon, lat + 0.0009],
  ];
  const start = Date.now() - 30 * 60_000;
  const recorder = new WalkRecorder();
  corners.forEach(([x = 0, y = 0], index) =>
    recorder.add(sample(x, y, { accuracy: 5, at: start + index * 120_000 })),
  );
  return recorder.finish();
}

const counts = async (db: SqlDatabase) =>
  db.get<{ pending: number; done: number; failed: number }>(
    `SELECT sum(state = 'pending') AS pending, sum(state = 'done') AS done,
       sum(state = 'failed') AS failed FROM outbox`,
  );

/** Keeps syncing until there's nothing left, as the app does when it's back online. */
async function syncUntilDone(engine: SyncEngine, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await engine.sync();
    if (result.state === 'done') return attempt + 1;
    expect(result.state).toBe('offline');
  }
  throw new Error('Sync never finished');
}

describe('working offline (SPEC milestone 2 acceptance test)', () => {
  let api: Harness;
  let apiUrl: string;
  let manager: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    await api.app.listen({ host: '127.0.0.1', port: 0 });
    apiUrl = `http://127.0.0.1:${(api.app.server.address() as AddressInfo).port}`;
    manager = await api.user('coop_manager', await api.organisation());
  });
  afterAll(() => api.stop());

  it('creates 20 deliveries in airplane mode, reconnects, and syncs each exactly once', async () => {
    const clerk = await api.user('clerk', manager.organisationId);
    const phone = await setUpPhone(api, manager, clerk, apiUrl);
    const [text] = await phone.records.consentTexts();
    expect(text?.version).toBe('draft-0-en');

    // Airplane mode: register a farmer, map a plot and record 20 deliveries.
    phone.network.online = false;
    const requestsBefore = phone.network.requests;
    const farmerId = await phone.records.registerFarmer({
      memberNumber: `OFFLINE-${newId()}`,
      fullName: 'Synthetic Offline Farmer',
      consentTextVersion: 'draft-0-en',
      consentReadAloud: true,
    });
    const plotId = await phone.records.savePlot(farmerId, 'coffee', walkSquare());
    const deliveryIds: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      deliveryIds.push(
        await phone.records.recordDelivery({
          farmerId,
          plotId,
          crop: 'coffee',
          weightKg: `${10 + index}.25`,
          grade: 'Synthetic grade',
          collectionPoint: 'Synthetic station',
        }),
      );
    }
    expect(await phone.engine.sync()).toMatchObject({ state: 'offline', sent: 0 });
    expect(phone.network.requests).toBe(requestsBefore); // Nothing left the phone.
    expect(await counts(phone.db)).toEqual({ pending: 22, done: 0, failed: 0 });
    expect(await phone.records.today()).toMatchObject({
      deliveries: 20,
      kilograms: '395.000',
      farmersRegistered: 1,
      plotsMapped: 1,
    });

    // Back online, on a bad connection: some responses are lost after the server has saved the
    // change. Two syncs also start at the same time, as when the app reconnects and the clerk taps
    // "Sync now".
    phone.network.online = true;
    phone.network.loseResponses = (n) => n % 3 === 0;
    const [first, second] = await Promise.all([phone.engine.sync(), phone.engine.sync()]);
    expect(second).toBe(first);
    await syncUntilDone(phone.engine);

    expect(phone.network.replays).toBeGreaterThan(0);
    expect(await counts(phone.db)).toEqual({ pending: 0, done: 22, failed: 0 });

    // Exactly once on the server, with the IDs the phone chose.
    const saved = await api.db.delivery.findMany({ where: { farmerId }, orderBy: { id: 'asc' } });
    expect(saved.map(({ id }) => id)).toEqual([...deliveryIds].sort());
    expect(saved.map(({ weightKg }) => weightKg.toFixed(2)).sort()).toEqual(
      Array.from({ length: 20 }, (_, index) => `${10 + index}.25`).sort(),
    );
    expect(await api.db.farmer.count({ where: { id: farmerId } })).toBe(1);
    expect(await api.db.plot.count({ where: { farmerId } })).toBe(1);
    expect(
      await api.db.event.count({
        where: { type: 'delivery.recorded', entityId: { in: deliveryIds } },
      }),
    ).toBe(20);
    expect(
      await api.db.auditLog.count({
        where: { action: 'delivery.recorded', entityId: { in: deliveryIds } },
      }),
    ).toBe(20);
    expect(await api.db.idempotencyKey.count({ where: { userId: clerk.id } })).toBe(22);

    // The phone now shows the server's result, and keeps no request bodies.
    const local = await phone.db.get<{ status: string; area_ha: string; sync: string }>(
      `SELECT status, area_ha, sync FROM plot WHERE id = ?`,
      [plotId],
    );
    expect(local).toMatchObject({ status: 'ok', sync: 'synced' });
    expect(Number(local?.area_ha)).toBeCloseTo(1, 1);
    expect(
      await phone.db.get(`SELECT count(*) AS count FROM outbox WHERE body IS NOT NULL`),
    ).toEqual({ count: 0 });
    expect(await phone.engine.status()).toMatchObject({ pending: 0, failed: 0 });
  });

  it('rejects a mocked location on the phone, so it is never saved or sent', async () => {
    const clerk = await api.user('clerk', manager.organisationId);
    const phone = await setUpPhone(api, manager, clerk, apiUrl);
    const recorder = new WalkRecorder();
    recorder.add(sample(36.95, -0.42, { at: Date.now() - 60_000 }));

    expect(() => recorder.add(sample(36.951, -0.42, { mocked: true }))).toThrow(
      new CaptureError('mocked_location'),
    );
    expect(() => recorder.finish()).toThrow('walk_abandoned');
    expect(await counts(phone.db)).toEqual({ pending: null, done: null, failed: null });
  });

  it('marks records refused by the server as failed, and still sends the rest', async () => {
    const clerk = await api.user('clerk', manager.organisationId);
    const phone = await setUpPhone(api, manager, clerk, apiUrl);
    const farmerId = await phone.records.registerFarmer({
      memberNumber: `WITHDRAWN-${newId()}`,
      fullName: 'Synthetic Farmer',
      consentTextVersion: 'draft-0-en',
      consentReadAloud: true,
    });
    const plotId = await phone.records.savePlot(farmerId, 'coffee', walkSquare());
    await syncUntilDone(phone.engine);

    // While the phone is offline, the farmer withdraws consent at the office.
    phone.network.online = false;
    const before = await phone.records.recordDelivery({
      farmerId,
      plotId,
      crop: 'coffee',
      weightKg: '5',
      grade: 'Synthetic grade',
      collectionPoint: 'Synthetic station',
    });
    await api.ok(manager, 'POST', `/farmers/${farmerId}/consents/withdraw`, {
      channel: 'in_person',
    });
    const other = await phone.records.registerFarmer({
      memberNumber: `OTHER-${newId()}`,
      fullName: 'Another Synthetic Farmer',
      consentTextVersion: 'draft-0-en',
      consentReadAloud: true,
    });

    phone.network.online = true;
    expect(await phone.engine.sync()).toMatchObject({ state: 'done', sent: 1, failed: 1 });
    expect(await phone.engine.failedRequests()).toEqual([
      expect.objectContaining({
        entityType: 'delivery',
        entityId: before,
        error: expect.stringContaining('consent_required'),
      }),
    ]);
    expect(await api.db.delivery.count({ where: { id: before } })).toBe(0);
    expect(await api.db.farmer.count({ where: { id: other } })).toBe(1);

    // Retrying never sends a refused request again.
    const requests = phone.network.requests;
    expect(await phone.engine.sync()).toMatchObject({ state: 'done', sent: 0, failed: 0 });
    expect(phone.network.requests).toBe(requests);
  });

  it('keeps unsent records when the session ends, and sends them after the PIN', async () => {
    const clerk = await api.user('clerk', manager.organisationId);
    const phone = await setUpPhone(api, manager, clerk, apiUrl);
    await phone.records.registerFarmer({
      memberNumber: `SESSION-${newId()}`,
      fullName: 'Synthetic Farmer',
      consentTextVersion: 'draft-0-en',
      consentReadAloud: true,
    });

    // The server ends every session for this clerk, for example after a lost refresh response.
    await api.db.session.updateMany({
      where: { userId: clerk.id },
      data: { revokedAt: new Date() },
    });
    expect(await phone.engine.sync()).toMatchObject({ state: 'signed_out', sent: 0 });
    expect(await phone.client.hasSession()).toBe(false);
    expect(await counts(phone.db)).toMatchObject({ pending: 1 });

    await phone.client.signIn(PIN);
    expect(await phone.engine.sync()).toMatchObject({ state: 'done', sent: 1 });
  });
});
