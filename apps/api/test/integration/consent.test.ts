import { sha256Hex } from '@asili-trace/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSENT_TEXT, Harness, type TestFarmer, type TestUser } from './harness.js';

describe('consent', () => {
  let api: Harness;
  let clerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    clerk = await api.user('clerk', await api.organisation());
  });
  afterAll(() => api.stop());

  const withdraw = (farmer: TestFarmer) =>
    api.call(clerk, 'POST', `/farmers/${farmer.id}/consents/withdraw`, { channel: 'in_person' });

  const give = (farmer: TestFarmer, change: object = {}) =>
    api.call(clerk, 'POST', `/farmers/${farmer.id}/consents`, {
      textVersion: CONSENT_TEXT,
      channel: 'in_person',
      givenAt: new Date().toISOString(),
      ...change,
    });

  const consentRequired = {
    error: {
      code: 'consent_required',
      message: 'This farmer has not given consent or has withdrawn it',
    },
  };

  it('does not save a farmer whose consent is missing or invalid', async () => {
    const before = await api.db.farmer.count({
      where: { cooperativeId: clerk.organisationId ?? '' },
    });
    const inputs = [
      { status: 400, consent: undefined },
      {
        status: 422,
        consent: { textVersion: 'unknown', channel: 'in_person', givenAt: '2026-01-01T00:00:00Z' },
      },
      {
        status: 422,
        consent: {
          textVersion: CONSENT_TEXT,
          channel: 'in_person',
          givenAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      },
    ];
    for (const { status, consent } of inputs) {
      const response = await api.call(clerk, 'POST', '/farmers', api.farmerInput({ consent }));
      expect(response.statusCode).toBe(status);
    }
    const after = await api.db.farmer.count({
      where: { cooperativeId: clerk.organisationId ?? '' },
    });
    expect(after).toBe(before);
  });

  it('refuses new plots and deliveries without active consent, but keeps old records', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const addPlot = () => api.call(clerk, 'POST', `/farmers/${farmer.id}/plots`, api.plotInput());
    const addDelivery = () =>
      api.call(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot));

    const delivery = await addDelivery();
    expect(delivery.statusCode).toBe(201);
    expect((await withdraw(farmer)).statusCode).toBe(200);

    for (const response of [await addPlot(), await addDelivery()]) {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual(consentRequired);
    }
    expect(await api.db.plot.count({ where: { farmerId: farmer.id } })).toBe(1);
    expect(await api.db.delivery.count({ where: { farmerId: farmer.id } })).toBe(1);

    // Existing records are still there for legal traceability.
    expect((await api.call(clerk, 'GET', `/plots/${plot.id}`)).statusCode).toBe(200);
    const deliveryId = delivery.json<{ id: string }>().id;
    expect((await api.call(clerk, 'GET', `/deliveries/${deliveryId}`)).statusCode).toBe(200);

    // New consent allows new records again.
    expect((await give(farmer)).statusCode).toBe(201);
    expect((await addPlot()).statusCode).toBe(201);
    expect((await addDelivery()).statusCode).toBe(201);
  });

  it('refuses a farmer who has no consent record at all', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    await api.db.consent.deleteMany({ where: { farmerId: farmer.id } });

    const responses = [
      await api.call(clerk, 'POST', `/farmers/${farmer.id}/plots`, api.plotInput()),
      await api.call(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot)),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual(consentRequired);
    }
  });

  it('also refuses them in the database, in case the API check is ever missed', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    await withdraw(farmer);

    await expect(
      api.db.$executeRaw`
        INSERT INTO "plot" SELECT (jsonb_populate_record(p, jsonb_build_object(
          'id', gen_random_uuid()))).* FROM "plot" p WHERE "id" = ${plot.id}::uuid`,
    ).rejects.toThrow('no active consent');
    await expect(
      api.db.$executeRaw`
        INSERT INTO "delivery" ("id", "farmer_id", "plot_id", "crop", "weight_kg", "grade",
          "delivered_at", "collection_point", "clerk_id", "updated_at")
        VALUES (gen_random_uuid(), ${farmer.id}::uuid, ${plot.id}::uuid, 'coffee', 1, 'A', now(),
          'Synthetic station', ${clerk.id}::uuid, now())`,
    ).rejects.toThrow('no active consent');
  });

  it('never saves a plot after a withdrawal that happens at the same time', async () => {
    for (let round = 0; round < 10; round += 1) {
      const farmer = await api.farmer(clerk);
      const [withdrawal, ...plots] = await Promise.all([
        withdraw(farmer),
        ...Array.from({ length: 4 }, () =>
          api.call(clerk, 'POST', `/farmers/${farmer.id}/plots`, api.plotInput()),
        ),
      ]);

      // Any other status would mean a deadlock or another unexpected database error.
      expect(withdrawal?.statusCode).toBe(200);
      for (const { statusCode } of plots) expect([201, 422]).toContain(statusCode);

      const consent = await api.db.consent.findFirstOrThrow({ where: { farmerId: farmer.id } });
      const events = await api.db.event.findMany({
        where: {
          type: 'plot.mapped',
          canonicalPayload: { path: ['data', 'farmerId'], equals: farmer.id },
        },
      });
      expect(events).toHaveLength(plots.filter(({ statusCode }) => statusCode === 201).length);
      for (const event of events) {
        expect(event.createdAt.getTime()).toBeLessThanOrEqual(consent.withdrawnAt?.getTime() ?? 0);
      }
    }
  });

  it('makes a withdrawal wait for a plot being saved, and later plots see the withdrawal', async () => {
    const farmer = await api.farmer(clerk);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));

    // Holds the same consent lock as a plot or delivery being saved.
    const saving = api.db.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "consent" WHERE "farmer_id" = ${farmer.id}::uuid FOR SHARE`;
      locked();
      await released;
    });
    await isLocked;

    let finished = false;
    const withdrawal = withdraw(farmer).then((response) => {
      finished = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(finished).toBe(false);

    release();
    await saving;
    expect((await withdrawal).statusCode).toBe(200);
    const response = await api.call(clerk, 'POST', `/farmers/${farmer.id}/plots`, api.plotInput());
    expect(response.json()).toEqual(consentRequired);
  });

  it('allows only one active consent, even with simultaneous requests', async () => {
    const farmer = await api.farmer(clerk);
    expect((await give(farmer)).statusCode).toBe(409);
    await withdraw(farmer);
    expect((await withdraw(farmer)).statusCode).toBe(409);

    const statuses = (await Promise.all([give(farmer), give(farmer), give(farmer)]))
      .map(({ statusCode }) => statusCode)
      .sort();
    expect(statuses).toEqual([201, 409, 409]);
  });

  it('does not let an older consent form undo a withdrawal', async () => {
    const farmer = await api.farmer(clerk);
    await withdraw(farmer);

    const response = await give(farmer, { givenAt: new Date(Date.now() - 60_000).toISOString() });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: 'consent_before_withdrawal' } });
  });

  it('does not let staff record consent as if it came by USSD', async () => {
    const farmer = await api.farmer(clerk);
    await withdraw(farmer);
    expect((await give(farmer, { channel: 'ussd' })).statusCode).toBe(400);
  });

  it('still allows corrections after consent is withdrawn', async () => {
    const farmer = await api.farmer(clerk);
    await withdraw(farmer);

    const response = await api.call(clerk, 'PATCH', `/farmers/${farmer.id}`, {
      fullName: 'Corrected Synthetic Name',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      fullName: 'Corrected Synthetic Name',
      hasActiveConsent: false,
    });
  });

  it('records both giving and withdrawing consent as events', async () => {
    const farmer = await api.farmer(clerk);
    await withdraw(farmer);
    const consent = await api.db.consent.findFirstOrThrow({ where: { farmerId: farmer.id } });
    const text = await api.db.consentText.findUniqueOrThrow({ where: { version: CONSENT_TEXT } });

    const events = await api.db.event.findMany({
      where: { entityType: 'consent', entityId: consent.id },
      orderBy: { id: 'asc' },
    });
    expect(events.map(({ type }) => type)).toEqual(['consent.given', 'consent.withdrawn']);
    expect(events[0]?.canonicalPayload).toMatchObject({ data: { textHash: sha256Hex(text.body) } });
    expect(events[1]?.canonicalPayload).toMatchObject({
      data: { withdrawalChannel: 'in_person', withdrawnAt: consent.withdrawnAt?.toISOString() },
    });
    expect(consent.withdrawalRecordedById).toBe(clerk.id);
  });
});
