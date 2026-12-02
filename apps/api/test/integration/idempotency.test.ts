import { randomBytes, randomUUID } from 'node:crypto';
import { uuidv7 } from '@asili-trace/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSENT_TEXT, Harness, type PlotBody, type TestFarmer, type TestUser } from './harness.js';

const newId = () => uuidv7(randomBytes(10));

describe('retrying requests with an Idempotency-Key', () => {
  let api: Harness;
  let clerk: TestUser;
  let farmer: TestFarmer;
  let plot: PlotBody;

  beforeAll(async () => {
    api = await Harness.start();
    clerk = await api.user('clerk', await api.organisation());
    farmer = await api.farmer(clerk);
    plot = await api.plot(clerk, farmer);
  });
  afterAll(() => api.stop());

  const post = (url: string, body: object, key: string, user: TestUser = clerk) =>
    api.call(user, 'POST', url, body, { 'idempotency-key': key });

  const count = async (id: string) => ({
    deliveries: await api.db.delivery.count({ where: { id } }),
    events: await api.db.event.count({ where: { entityId: id } }),
    audit: await api.db.auditLog.count({ where: { entityId: id } }),
  });

  it('saves the record once and returns it again for a retry', async () => {
    const key = randomUUID();
    const body = api.deliveryInput(farmer, plot);
    const first = await post('/deliveries', body, key);
    const retry = await post('/deliveries', body, key);

    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    expect(first.headers).not.toHaveProperty('idempotent-replayed');
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await count(first.json<{ id: string }>().id)).toEqual({
      deliveries: 1,
      events: 1,
      audit: 1,
    });
  });

  it('saves the record once when the same request arrives several times at once', async () => {
    const key = randomUUID();
    const body = api.deliveryInput(farmer, plot);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post('/deliveries', body, key)),
    );

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([201, 201, 201, 201, 201]);
    const ids = new Set(responses.map((response) => response.json<{ id: string }>().id));
    expect(ids.size).toBe(1);
    expect(await count([...ids][0] ?? '')).toEqual({ deliveries: 1, events: 1, audit: 1 });
  });

  it('works for every request the field app sends', async () => {
    const key = randomUUID();
    const body = api.farmerInput();
    const first = await post('/farmers', body, key);
    expect((await post('/farmers', body, key)).json()).toEqual(first.json());
    const registered = first.json<TestFarmer>();

    const plotBody = api.plotInput();
    const plotKey = randomUUID();
    const url = `/farmers/${registered.id}/plots`;
    const plotResponse = await post(url, plotBody, plotKey);
    expect((await post(url, plotBody, plotKey)).json()).toEqual(plotResponse.json());
    expect(await api.db.plot.count({ where: { farmerId: registered.id } })).toBe(1);

    // A retried withdrawal gets the same answer, instead of "no active consent to withdraw".
    const withdrawKey = randomUUID();
    const withdrawUrl = `/farmers/${registered.id}/consents/withdraw`;
    const withdrawal = { channel: 'in_person' };
    expect((await post(withdrawUrl, withdrawal, withdrawKey)).statusCode).toBe(200);
    expect((await post(withdrawUrl, withdrawal, withdrawKey)).statusCode).toBe(200);
    // Without the key, the same request is treated as new and refused.
    expect((await api.call(clerk, 'POST', withdrawUrl, withdrawal)).statusCode).toBe(409);

    const consentKey = randomUUID();
    const consent = {
      textVersion: CONSENT_TEXT,
      channel: 'in_person',
      givenAt: new Date().toISOString(),
    };
    const consentUrl = `/farmers/${registered.id}/consents`;
    expect((await post(consentUrl, consent, consentKey)).statusCode).toBe(201);
    expect((await post(consentUrl, consent, consentKey)).statusCode).toBe(201);
    expect(await api.db.consent.count({ where: { farmerId: registered.id } })).toBe(2);
  });

  it('refuses to reuse a key for a different request', async () => {
    const key = randomUUID();
    await post('/deliveries', api.deliveryInput(farmer, plot), key);

    const changed = await post(
      '/deliveries',
      api.deliveryInput(farmer, plot, { weightKg: '1' }),
      key,
    );
    expect(changed.statusCode).toBe(422);
    expect(changed.json()).toMatchObject({ error: { code: 'idempotency_key_reused' } });
    const otherRoute = await post('/farmers', api.farmerInput(), key);
    expect(otherRoute.json()).toMatchObject({ error: { code: 'idempotency_key_reused' } });
  });

  it('keeps each user’s keys separate', async () => {
    const other = await api.user('clerk', clerk.organisationId);
    const key = randomUUID();
    const body = api.deliveryInput(farmer, plot);
    const mine = await post('/deliveries', body, key);
    const theirs = await post('/deliveries', body, key, other);

    expect(theirs.statusCode).toBe(201);
    expect(theirs.json<{ id: string }>().id).not.toBe(mine.json<{ id: string }>().id);
  });

  it('runs a request again if it failed the first time', async () => {
    const registered = await api.farmer(clerk);
    await api.ok(clerk, 'POST', `/farmers/${registered.id}/consents/withdraw`, {
      channel: 'in_person',
    });
    const key = randomUUID();
    const url = `/farmers/${registered.id}/plots`;
    const body = api.plotInput();
    expect((await post(url, body, key)).statusCode).toBe(422);

    await api.ok(clerk, 'POST', `/farmers/${registered.id}/consents`, {
      textVersion: CONSENT_TEXT,
      channel: 'in_person',
      givenAt: new Date().toISOString(),
    });
    expect((await post(url, body, key)).statusCode).toBe(201);
  });

  it('refuses a key that is not a UUID', async () => {
    const response = await post('/deliveries', api.deliveryInput(farmer, plot), 'not-a-uuid');
    expect(response.statusCode).toBe(400);
  });

  it('still checks access before replaying', async () => {
    const key = randomUUID();
    const body = api.deliveryInput(farmer, plot);
    await post('/deliveries', body, key);
    await api.db.user.update({ where: { id: clerk.id }, data: { active: false } });
    try {
      expect((await post('/deliveries', body, key)).statusCode).toBe(401);
    } finally {
      await api.db.user.update({ where: { id: clerk.id }, data: { active: true } });
    }
  });
});

describe('IDs chosen by the field app', () => {
  let api: Harness;
  let clerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    clerk = await api.user('clerk', await api.organisation());
  });
  afterAll(() => api.stop());

  it('lets records made offline refer to each other', async () => {
    const [farmerId, plotId, deliveryId] = [newId(), newId(), newId()];
    const farmer = await api.ok<TestFarmer>(
      clerk,
      'POST',
      '/farmers',
      api.farmerInput({ id: farmerId }),
    );
    const plot = await api.plot(clerk, farmer, { id: plotId });
    const delivery = await api.ok<{ id: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { id: deliveryId }),
    );
    expect([farmer.id, plot.id, delivery.id]).toEqual([farmerId, plotId, deliveryId]);
  });

  it('refuses an ID that is already used, and saves nothing', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const id = newId();
    await api.ok(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot, { id }));

    const responses = [
      await api.call(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot, { id })),
      await api.call(clerk, 'POST', `/farmers/${farmer.id}/plots`, api.plotInput({ id: plot.id })),
      await api.call(clerk, 'POST', '/farmers', api.farmerInput({ id: farmer.id })),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'conflict' } });
    }
    expect(await api.db.plot.count({ where: { farmerId: farmer.id } })).toBe(1);
  });

  it('only accepts UUIDv7 IDs', async () => {
    const response = await api.call(
      clerk,
      'POST',
      '/farmers',
      api.farmerInput({ id: randomUUID() }),
    );
    expect(response.statusCode).toBe(400);
  });
});
