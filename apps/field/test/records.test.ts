import { beforeEach, describe, expect, it } from 'vitest';
import { ApiClient, type Fetch } from '../src/core/api';
import type { SqlDatabase } from '../src/core/database';
import { FieldRecords, RecordError } from '../src/core/records';
import { SyncEngine } from '../src/core/sync';
import { memorySecrets, newId, testDatabase } from './support';

const point = {
  captureMethod: 'point',
  geometry: { type: 'Point', coordinates: [36.95, -0.42] },
  gpsAccuracyM: 5,
  mockedLocation: false,
  capturedAt: '2026-12-01T06:00:00.000Z',
} as const;

const farmer = {
  memberNumber: 'M-1',
  fullName: 'Synthetic Farmer',
  consentTextVersion: 'draft-0-en',
  consentReadAloud: true,
};

describe('FieldRecords', () => {
  let db: SqlDatabase;
  let records: FieldRecords;
  beforeEach(async () => {
    db = await testDatabase();
    records = new FieldRecords(db, newId);
  });

  const outbox = () =>
    db.all<{ seq: number; path: string }>(`SELECT seq, path FROM outbox ORDER BY seq`);

  it('queues each request in the order it was made', async () => {
    const farmerId = await records.registerFarmer(farmer);
    await records.savePlot(farmerId, 'coffee', point);
    await records.withdrawConsent(farmerId);

    expect(await outbox()).toEqual([
      { seq: 1, path: '/farmers' },
      { seq: 2, path: `/farmers/${farmerId}/plots` },
      { seq: 3, path: `/farmers/${farmerId}/consents/withdraw` },
    ]);
  });

  it('needs the consent text to have been read aloud', async () => {
    await expect(records.registerFarmer({ ...farmer, consentReadAloud: false })).rejects.toEqual(
      new RecordError('consent_not_read'),
    );
    expect(await outbox()).toEqual([]);
  });

  it('refuses plots and deliveries after consent is withdrawn, without queuing anything', async () => {
    const farmerId = await records.registerFarmer(farmer);
    const plotId = await records.savePlot(farmerId, 'coffee', point);
    await records.withdrawConsent(farmerId);

    await expect(records.savePlot(farmerId, 'coffee', point)).rejects.toThrow('consent_required');
    await expect(
      records.recordDelivery({
        farmerId,
        plotId,
        crop: 'coffee',
        weightKg: '5',
        grade: 'A',
        collectionPoint: 'Synthetic station',
      }),
    ).rejects.toThrow('consent_required');
    expect(await outbox()).toHaveLength(3);
  });

  it('checks requests with the server’s rules before saving anything', async () => {
    await expect(records.registerFarmer({ ...farmer, phone: '0712' })).rejects.toThrow();
    const farmerId = await records.registerFarmer(farmer);
    const plotId = await records.savePlot(farmerId, 'coffee', point);
    await expect(
      records.recordDelivery({
        farmerId,
        plotId,
        crop: 'coffee',
        weightKg: '-1',
        grade: 'A',
        collectionPoint: 'Synthetic station',
      }),
    ).rejects.toThrow();
    await expect(
      records.recordDelivery({
        farmerId,
        plotId,
        crop: 'macadamia',
        weightKg: '1',
        grade: 'A',
        collectionPoint: 'Synthetic station',
      }),
    ).rejects.toThrow('wrong_crop');
    expect(await db.all(`SELECT id FROM delivery`)).toEqual([]);
    expect(await outbox()).toHaveLength(2);
  });

  it('finds farmers by name or member number, treating % and _ as plain text', async () => {
    await records.registerFarmer(farmer);
    await records.registerFarmer({ ...farmer, memberNumber: 'X_1', fullName: 'Other Name' });
    expect((await records.searchFarmers('synth')).map((f) => f.member_number)).toEqual(['M-1']);
    expect((await records.searchFarmers('x_')).map((f) => f.member_number)).toEqual(['X_1']);
    expect(await records.searchFarmers('%')).toEqual([]);
  });

  it('adds up today’s kilograms exactly', async () => {
    const farmerId = await records.registerFarmer(farmer);
    const plotId = await records.savePlot(farmerId, 'coffee', point);
    for (const weightKg of ['0.1', '0.2', '10.333']) {
      await records.recordDelivery({
        farmerId,
        plotId,
        crop: 'coffee',
        weightKg,
        grade: 'A',
        collectionPoint: 'Synthetic station',
      });
    }
    expect(await records.today()).toEqual({
      deliveries: 3,
      kilograms: '10.633',
      farmersRegistered: 1,
      plotsMapped: 1,
    });
  });
});

describe('SyncEngine', () => {
  async function phoneWithServer(respond: (url: string, init: RequestInit) => Response) {
    const db = await testDatabase();
    const secrets = memorySecrets();
    const fetch: Fetch = async (url, init) => {
      if (url.endsWith('/auth/refresh')) {
        return Response.json({ accessToken: 'a', refreshToken: 'r', expiresIn: 900 });
      }
      return respond(url, init);
    };
    const client = new ApiClient(secrets, fetch);
    await client.register({ apiUrl: 'https://api.example.test', deviceId: 'd', deviceSecret: 's' });
    await secrets.set('asili.refresh_token', 'r0');
    const records = new FieldRecords(db, newId);
    await records.registerFarmer(farmer);
    return { db, engine: new SyncEngine(db, client) };
  }

  it('stops and keeps the request when the server is busy, and says when to try again', async () => {
    const { db, engine } = await phoneWithServer(
      () => new Response('{}', { status: 503, headers: { 'retry-after': '5' } }),
    );
    expect(await engine.sync()).toEqual({ state: 'busy', sent: 0, failed: 0, retryAfter: 5 });
    expect(await db.get(`SELECT state, attempts FROM outbox`)).toEqual({
      state: 'pending',
      attempts: 1,
    });
  });

  it('sends the same Idempotency-Key every time it retries a request', async () => {
    const keys: string[] = [];
    let calls = 0;
    const { engine } = await phoneWithServer((url, init) => {
      keys.push(new Headers(init.headers).get('idempotency-key') ?? '');
      calls += 1;
      if (calls === 1) throw new TypeError('The connection was lost');
      return Response.json({ hasActiveConsent: true }, { status: 201 });
    });

    expect((await engine.sync()).state).toBe('offline');
    // The second attempt succeeds. Later requests are downloads, which have no key.
    expect((await engine.sync()).sent).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
  });
});
