import {
  captureMethods,
  consentChannels,
  crops,
  genders,
  organisationTypes,
  userRoles,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runPrisma } from './global-setup.js';
import { CONSENT_TEXT, Harness, type TestUser } from './harness.js';

describe('the migrated database', () => {
  let api: Harness;
  let clerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    clerk = await api.user('clerk', await api.organisation());
  });
  afterAll(() => api.stop());

  it('matches schema.prisma', () => {
    const output = runPrisma(inject('databaseUrl'), [
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema=prisma/schema.prisma',
      '--exit-code',
    ]);
    // If Prisma's engine can't start, it can print nothing and still exit with 0. Checking for
    // this message means that can't pass as "no differences".
    expect(output).toContain('No difference detected');
  });

  it('reports that it is ready', async () => {
    const response = await api.call(null, 'GET', '/ready');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', service: 'api' });
  });

  it.each([
    ['organisation_type', organisationTypes],
    ['user_role', userRoles],
    ['crop', crops],
    ['gender', genders],
    ['consent_channel', consentChannels],
    ['capture_method', captureMethods],
  ])('has the same %s values as packages/shared', async (name, expected) => {
    const rows = await api.db.$queryRawUnsafe<{ value: string }[]>(
      `SELECT unnest(enum_range(NULL::"${name}"))::text AS "value"`,
    );
    expect(rows.map(({ value }) => value)).toEqual([...expected]);
  });

  it('has the required timestamps, weight type and UUID keys', async () => {
    const tables = await api.db.$queryRaw<{ name: string; columns: string[] }[]>`
      SELECT "table_name" AS "name", array_agg("column_name"::text) AS "columns"
      FROM information_schema.columns
      WHERE "table_schema" = 'public' AND "table_name" IN (
        SELECT tablename FROM pg_tables WHERE schemaname = 'public'
          AND tablename NOT IN ('_prisma_migrations', 'spatial_ref_sys'))
      GROUP BY "table_name"`;
    expect(tables).toHaveLength(15);
    for (const { name, columns } of tables) {
      expect(columns, name).toEqual(expect.arrayContaining(['created_at', 'updated_at']));
    }

    const [weight] = await api.db.$queryRaw<unknown[]>`
      SELECT "numeric_precision" AS "precision", "numeric_scale" AS "scale"
      FROM information_schema.columns
      WHERE "table_name" = 'delivery' AND "column_name" = 'weight_kg'`;
    expect(weight).toEqual({ precision: 12, scale: 3 });

    // The 13th hex digit of a UUID is its version.
    const farmer = await api.farmer(clerk);
    expect(farmer.id[14]).toBe('7');
  });

  it('stores plots in WGS 84 with a spatial index', async () => {
    const [column] = await api.db.$queryRaw<unknown[]>`
      SELECT "srid", "type" FROM geometry_columns WHERE "f_table_name" = 'plot'`;
    expect(column).toEqual({ srid: 4326, type: 'GEOMETRY' });
    const [index] = await api.db.$queryRaw<[{ definition: string }]>`
      SELECT indexdef AS "definition" FROM pg_indexes WHERE indexname = 'plot_geometry_idx'`;
    expect(index.definition).toContain('USING gist');
  });

  describe('append-only tables', () => {
    const changes = {
      audit_log: `UPDATE "audit_log" SET "action" = 'changed'`,
      event: `UPDATE "event" SET "type" = 'changed'`,
      consent_text: `UPDATE "consent_text" SET "body" = 'changed'`,
    };

    it.each(Object.entries(changes))('refuse any change to %s', async (table, update) => {
      await api.farmer(clerk); // Makes sure that there are rows to protect.
      const count = async () =>
        (
          await api.db.$queryRawUnsafe<[{ count: number }]>(
            `SELECT count(*)::int AS "count" FROM "${table}"`,
          )
        )[0].count;
      expect(await count()).toBeGreaterThan(0);

      for (const statement of [update, `DELETE FROM "${table}"`, `TRUNCATE "${table}" CASCADE`]) {
        await expect(api.db.$executeRawUnsafe(statement), statement).rejects.toThrow('append-only');
      }
      expect(await count()).toBeGreaterThan(0);
    });

    it('let an event join one anchoring batch, once, with no other changes', async () => {
      const farmer = await api.farmer(clerk);
      const event = await api.db.event.findFirstOrThrow({ where: { entityId: farmer.id } });
      const update = (data: object) => api.db.event.update({ where: { id: event.id }, data });

      await expect(update({ anchorBatchId: uuidv7(), eventHash: '0'.repeat(64) })).rejects.toThrow(
        'append-only',
      );
      await update({ anchorBatchId: uuidv7() });
      await expect(update({ anchorBatchId: uuidv7() })).rejects.toThrow('append-only');
      await expect(update({ anchorBatchId: null })).rejects.toThrow('append-only');
    });
  });

  describe('constraints', () => {
    const addUser = (data: object) =>
      api.db.user.create({
        data: {
          id: uuidv7(),
          name: 'Synthetic',
          organisationId: clerk.organisationId,
          ...data,
        } as never,
      });

    it.each([
      ['a clerk with a password', { role: 'clerk', pinHash: 'x', passwordHash: 'x' }],
      ['a manager without a password', { role: 'coop_manager', email: 'a@example.test' }],
      [
        'a manager without an organisation',
        {
          role: 'coop_manager',
          email: 'b@example.test',
          passwordHash: 'x',
          organisationId: null,
        },
      ],
      [
        'an email with capital letters',
        { role: 'coop_manager', email: 'C@example.test', passwordHash: 'x' },
      ],
    ])('refuse %s', async (_name, data) => {
      await expect(addUser(data)).rejects.toThrow(/check/i);
    });

    it('refuse a second active consent', async () => {
      const farmer = await api.farmer(clerk);
      await expect(
        api.db.consent.create({
          data: {
            id: uuidv7(),
            farmerId: farmer.id,
            textVersion: CONSENT_TEXT,
            channel: 'ussd',
            givenAt: new Date(),
          },
        }),
      ).rejects.toThrow(/unique/i);
    });

    it('refuse invalid plots, usable mocked plots and weights of zero', async () => {
      const farmer = await api.farmer(clerk);
      const plot = await api.plot(clerk, farmer);
      const delivery = await api.ok<{ id: string }>(
        clerk,
        'POST',
        '/deliveries',
        api.deliveryInput(farmer, plot),
      );

      const bowTie = 'POLYGON((0 0, 1 1, 1 0, 0 1, 0 0))';
      await expect(
        api.db.$executeRaw`
          UPDATE "plot" SET "geometry" = ST_GeomFromText(${bowTie}, 4326)
          WHERE "id" = ${plot.id}::uuid`,
      ).rejects.toThrow('plot_geometry_valid_check');
      await expect(
        api.db.$executeRaw`
          UPDATE "plot" SET "mocked_location" = true WHERE "id" = ${plot.id}::uuid`,
      ).rejects.toThrow('plot_mocked_location_check');
      await expect(
        api.db.$executeRaw`
          UPDATE "delivery" SET "weight_kg" = 0 WHERE "id" = ${delivery.id}::uuid`,
      ).rejects.toThrow('delivery_weight_check');
    });
  });
});
