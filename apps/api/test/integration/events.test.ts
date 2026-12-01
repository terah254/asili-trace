import {
  hashCanonicalJson,
  hashEvent,
  type EventPayload,
  type JsonValue,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordChange } from '../../src/changes.js';
import { geometryHmac } from '../../src/plots.js';
import { CONSENT_TEXT, Harness, randomPhone, unique, type TestUser } from './harness.js';

describe('events and the audit log', () => {
  let api: Harness;
  let clerk: TestUser;
  let cooperativeId: string;

  beforeAll(async () => {
    api = await Harness.start();
    cooperativeId = await api.organisation();
    clerk = await api.user('clerk', cooperativeId);
  });
  afterAll(() => api.stop());

  it('saves one event and one audit entry for each change', async () => {
    const coop = await api.organisation();
    const staff = await api.user('coop_manager', coop);
    const farmer = await api.farmer(staff, { phone: randomPhone() });
    const plot = await api.plot(staff, farmer, { mockedLocation: true });
    const usable = await api.plot(staff, farmer, { gpsAccuracyM: 500 });
    await api.ok(staff, 'POST', '/deliveries', api.deliveryInput(farmer, usable));
    await api.ok(staff, 'PATCH', `/farmers/${farmer.id}`, { fullName: 'Corrected Name' });
    await api.ok(staff, 'POST', `/farmers/${farmer.id}/consents/withdraw`, {
      channel: 'in_person',
    });

    const events = await api.db.event.findMany({
      where: { organisationId: coop },
      orderBy: { id: 'asc' },
    });
    const types = events.map(({ type }) => type);
    expect(types.filter((type) => type !== 'flag.raised')).toEqual([
      'farmer.registered',
      'consent.given',
      'plot.mapped',
      'plot.mapped',
      'delivery.recorded',
      'farmer.updated',
      'consent.withdrawn',
    ]);
    expect(types.filter((type) => type === 'flag.raised').length).toBe(
      await api.db.flag.count({ where: { organisationId: coop } }),
    );
    expect(await api.db.flag.count({ where: { entityId: plot.id, status: 'open' } })).toBe(1);

    const audit = await api.db.auditLog.findMany({
      where: { organisationId: coop },
      orderBy: { id: 'asc' },
    });
    expect(audit.map(({ action }) => action)).toEqual(types);
    for (const entry of audit) {
      expect(entry.actorUserId).toBe(staff.id);
      expect(entry.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
      expect(entry.afterHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const update = audit.find(({ action }) => action === 'farmer.updated');
    const registered = audit.find(({ action }) => action === 'farmer.registered');
    expect(update?.beforeHash).toBe(registered?.afterHash);
    expect(update?.afterHash).not.toBe(update?.beforeHash);
  });

  it('gives the same hash when recalculated from the stored data', async () => {
    // Non-ASCII text and exact decimals are the values most likely to change when stored.
    const farmer = await api.farmer(clerk, { fullName: 'Ng’ang’a “Synthetic” 😀' });
    const plot = await api.plot(clerk, farmer);
    await api.ok(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, {
        weightKg: '0.1',
        grade: 'AA “€” \\ / 😀',
        collectionPoint: 'Kĩrĩnyaga station\n2',
      }),
    );

    const events = await api.db.event.findMany({ where: { organisationId: cooperativeId } });
    expect(events.length).toBeGreaterThanOrEqual(4);
    for (const event of events) {
      const payload = event.canonicalPayload as unknown as EventPayload;
      expect(hashEvent(payload).hash).toBe(event.eventHash);
      // The other columns must agree with the payload that was hashed.
      expect(payload).toMatchObject({
        id: event.id,
        type: event.type,
        at: event.createdAt.toISOString(),
        org: event.organisationId,
        entity: { type: event.entityType, id: event.entityId },
      });

      const tampered = { ...payload, data: { ...payload.data, extra: 'x' } };
      expect(hashEvent(tampered).hash).not.toBe(event.eventHash);
    }
    const delivery = events.find(({ type }) => type === 'delivery.recorded');
    expect(delivery?.canonicalPayload).toMatchObject({ data: { weightKg: '0.100' } });
  });

  it('puts HMACs in place of personal data, and leaves out gender', async () => {
    const coop = await api.organisation();
    const staff = await api.user('clerk', coop);
    const personal = {
      memberNumber: unique('Member'),
      fullName: 'Synthetic Private Name',
      phone: randomPhone(),
      nationalId: 'SYNTH1234567',
    };
    const farmer = await api.farmer(staff, { ...personal, gender: 'female' });
    const plot = await api.plot(staff, farmer);
    const coordinates = plot.geometry.coordinates.flat(2).map(String);

    const events = await api.db.event.findMany({ where: { organisationId: coop } });
    const text = JSON.stringify(events);
    for (const value of [...Object.values(personal), ...coordinates, 'female']) {
      expect(text).not.toContain(value);
    }

    expect(events.find(({ type }) => type === 'farmer.registered')?.canonicalPayload).toMatchObject(
      {
        data: {
          memberNumberHmac: api.privacy.hmac(personal.memberNumber),
          fullNameHmac: api.privacy.hmac(personal.fullName),
          phoneHmac: api.privacy.hmac(personal.phone),
          nationalIdHmac: api.privacy.hmac(personal.nationalId),
        },
      },
    );
    expect(text).not.toContain(api.privacy.hmac('female'));

    // The location HMAC can be recalculated later from what the API returns.
    const stored = await api.ok<{ geometry: JsonValue }>(staff, 'GET', `/plots/${plot.id}`);
    expect(events.find(({ type }) => type === 'plot.mapped')?.canonicalPayload).toMatchObject({
      data: { geometryHmac: geometryHmac(api.privacy, stored.geometry) },
    });
  });

  it('encrypts personal data in the database and returns it to authorised staff', async () => {
    const personal = {
      fullName: 'Another Synthetic Name',
      phone: randomPhone(),
      nationalId: 'SYNTH7654321',
    };
    const { id } = await api.farmer(clerk, personal);

    const [row] = await api.db.$queryRaw<[{ text: string }]>`
      SELECT to_jsonb(f)::text AS "text" FROM "farmer" f WHERE "id" = ${id}::uuid`;
    for (const value of Object.values(personal)) expect(row.text).not.toContain(value);
    const farmer = await api.db.farmer.findUniqueOrThrow({ where: { id } });
    for (const stored of [
      farmer.fullNameEncrypted,
      farmer.phoneEncrypted,
      farmer.nationalIdEncrypted,
    ]) {
      expect(stored).toMatch(/^v1\.k1\./);
    }

    expect(await api.ok(clerk, 'GET', `/farmers/${id}`)).toMatchObject(personal);
    // Lists only include what's needed to find a farmer.
    const list = await api.call(clerk, 'GET', '/farmers?limit=100');
    expect(list.body).toContain(personal.fullName);
    expect(list.body).not.toContain(personal.phone);
    expect(list.body).not.toContain(personal.nationalId);
  });

  it('can clear optional details', async () => {
    const { id } = await api.farmer(clerk, { phone: randomPhone(), nationalId: 'SYNTH0000001' });
    await api.ok(clerk, 'PATCH', `/farmers/${id}`, { phone: null, nationalId: null });
    expect(await api.db.farmer.findUnique({ where: { id } })).toMatchObject({
      phoneEncrypted: null,
      phoneHmac: null,
      nationalIdEncrypted: null,
      nationalIdHmac: null,
    });
  });

  it('records nothing when a correction changes nothing', async () => {
    const { id } = await api.farmer(clerk, { fullName: 'Same Synthetic Name' });
    const count = () => api.db.event.count({ where: { entityId: id } });
    const before = await count();
    await api.ok(clerk, 'PATCH', `/farmers/${id}`, { fullName: 'Same Synthetic Name' });
    expect(await count()).toBe(before);
  });

  describe('saving a change and its event together', () => {
    /** Makes the database refuse new rows for one cooperative in one table, for one test. */
    async function failInserts(table: 'event' | 'audit_log', run: (coop: string) => Promise<void>) {
      const coop = await api.organisation();
      const name = `test_fail_${coop.replaceAll('-', '')}`;
      await api.db.$executeRawUnsafe(`
        CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$`);
      await api.db.$executeRawUnsafe(`
        CREATE TRIGGER "${name}" BEFORE INSERT ON "${table}" FOR EACH ROW
        WHEN (NEW."organisation_id" = '${coop}') EXECUTE FUNCTION "${name}"()`);
      try {
        await run(coop);
      } finally {
        await api.db.$executeRawUnsafe(`DROP FUNCTION "${name}"() CASCADE`);
      }
    }

    it.each(['event', 'audit_log'] as const)(
      'undoes the whole change if the %s row cannot be saved',
      (table) =>
        failInserts(table, async (coop) => {
          const staff = await api.user('clerk', coop);
          const response = await api.call(staff, 'POST', '/farmers', api.farmerInput());

          expect(response.statusCode).toBe(500);
          // The database error isn't shown to the user.
          expect(response.body).not.toContain('synthetic failure');
          expect(await api.db.farmer.count({ where: { cooperativeId: coop } })).toBe(0);
          expect(await api.db.event.count({ where: { organisationId: coop } })).toBe(0);
          expect(await api.db.auditLog.count({ where: { organisationId: coop } })).toBe(0);
        }),
    );

    it('saves no event if the change fails', async () => {
      const memberNumber = unique('M');
      await api.farmer(clerk, { memberNumber });
      const count = () => api.db.event.count({ where: { organisationId: cooperativeId } });
      const before = await count();

      const response = await api.call(clerk, 'POST', '/farmers', api.farmerInput({ memberNumber }));
      expect(response.statusCode).toBe(409);
      expect(await count()).toBe(before);
    });

    it('undoes the farmer if their consent cannot be saved', async () => {
      const memberNumber = unique('M');
      const response = await api.call(
        clerk,
        'POST',
        '/farmers',
        api.farmerInput({
          memberNumber,
          consent: {
            textVersion: `${CONSENT_TEXT}-missing`,
            channel: 'in_person',
            givenAt: new Date().toISOString(),
          },
        }),
      );
      expect(response.statusCode).toBe(422);
      expect(await api.db.farmer.count({ where: { memberNumber } })).toBe(0);
    });

    it('refuses event data with decimal numbers, and saves nothing', async () => {
      const id = uuidv7();
      await expect(
        api.db.$transaction((tx) =>
          recordChange(
            tx,
            { userId: null, deviceId: null, requestId: null },
            {
              action: 'delivery.recorded',
              entity: { type: 'delivery', id },
              organisationId: cooperativeId,
              after: { weightKg: 12.5 },
            },
          ),
        ),
      ).rejects.toThrow('safe integer');
      expect(await api.db.auditLog.count({ where: { entityId: id } })).toBe(0);
    });
  });

  it('stores audit hashes that match the canonical form of the recorded state', async () => {
    const { id } = await api.ok<{ id: string }>(
      await api.user('admin', null),
      'POST',
      '/organisations',
      { type: 'processor', name: unique('Synthetic processor'), county: 'Kiambu' },
    );
    const event = await api.db.event.findFirstOrThrow({ where: { entityId: id } });
    const entry = await api.db.auditLog.findFirstOrThrow({ where: { entityId: id } });
    const { data } = event.canonicalPayload as unknown as EventPayload;
    expect(entry.beforeHash).toBeNull();
    expect(entry.afterHash).toBe(hashCanonicalJson(data));
  });
});
