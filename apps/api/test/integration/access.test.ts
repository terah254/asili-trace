import { userRoles } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Harness,
  PASSWORD,
  PIN,
  unique,
  type PlotBody,
  type TestFarmer,
  type TestUser,
} from './harness.js';

const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

describe('access between cooperatives', () => {
  let api: Harness;
  let clerkA: TestUser;
  let managerA: TestUser;
  let clerkB: TestUser;
  let managerB: TestUser;
  let admin: TestUser;
  let farmerA: TestFarmer;
  let plotA: PlotBody;
  let deliveryA: { id: string };

  beforeAll(async () => {
    api = await Harness.start();
    const coopA = await api.organisation();
    const coopB = await api.organisation();
    clerkA = await api.user('clerk', coopA);
    managerA = await api.user('coop_manager', coopA);
    clerkB = await api.user('clerk', coopB);
    managerB = await api.user('coop_manager', coopB);
    admin = await api.user('admin', null);
    farmerA = await api.farmer(clerkA);
    plotA = await api.plot(clerkA, farmerA);
    deliveryA = await api.ok(clerkA, 'POST', '/deliveries', api.deliveryInput(farmerA, plotA));
  });
  afterAll(() => api.stop());

  const readUrls = () => [
    `/farmers/${farmerA.id}`,
    `/farmers/${farmerA.id}/plots`,
    `/farmers/${farmerA.id}/deliveries`,
    `/plots/${plotA.id}`,
    `/deliveries/${deliveryA.id}`,
  ];

  it("lets a cooperative's own staff and admins read its records", async () => {
    for (const user of [clerkA, managerA, admin]) {
      for (const url of readUrls()) {
        expect((await api.call(user, 'GET', url)).statusCode, url).toBe(200);
      }
    }
  });

  it("never shows another cooperative's records or whether they exist", async () => {
    for (const user of [clerkB, managerB]) {
      for (const url of readUrls()) {
        const response = await api.call(user, 'GET', url);
        expect(response.statusCode, url).toBe(404);
        expect(response.json(), url).toEqual(NOT_FOUND);

        // A record that doesn't exist gets exactly the same response.
        const missing = await api.call(
          user,
          'GET',
          url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, uuidv7()),
        );
        expect(missing.json()).toEqual(NOT_FOUND);
      }
    }
  });

  it("never changes another cooperative's records", async () => {
    const count = async () => [
      await api.db.plot.count({ where: { farmerId: farmerA.id } }),
      await api.db.delivery.count({ where: { farmerId: farmerA.id } }),
      await api.db.consent.count({ where: { farmerId: farmerA.id, withdrawnAt: null } }),
    ];
    const farmerBefore = await api.db.farmer.findUnique({ where: { id: farmerA.id } });
    const countBefore = await count();

    for (const user of [clerkB, managerB]) {
      const responses = [
        await api.call(user, 'PATCH', `/farmers/${farmerA.id}`, { fullName: 'Changed' }),
        await api.call(user, 'POST', `/farmers/${farmerA.id}/plots`, api.plotInput()),
        await api.call(user, 'POST', '/deliveries', api.deliveryInput(farmerA, plotA)),
        await api.call(user, 'POST', `/farmers/${farmerA.id}/consents`, {
          textVersion: 'draft-0-en',
          channel: 'in_person',
          givenAt: new Date().toISOString(),
        }),
        await api.call(user, 'POST', `/farmers/${farmerA.id}/consents/withdraw`, {
          channel: 'in_person',
        }),
      ];
      for (const response of responses) {
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(NOT_FOUND);
      }
    }
    expect(await api.db.farmer.findUnique({ where: { id: farmerA.id } })).toEqual(farmerBefore);
    expect(await count()).toEqual(countBefore);
  });

  it("cannot use another cooperative's plot for its own farmer", async () => {
    const farmerB = await api.farmer(clerkB);
    const response = await api.call(
      clerkB,
      'POST',
      '/deliveries',
      api.deliveryInput(farmerB, plotA),
    );
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: 'wrong_plot' } });
  });

  it('only lists its own farmers, users and devices, even when paging from another record', async () => {
    const farmerB = await api.farmer(clerkB);
    const list = async (user: TestUser, url: string) =>
      (await api.ok<{ items: { id: string }[] }>(user, 'GET', url)).items.map(({ id }) => id);

    expect(await list(clerkB, '/farmers')).not.toContain(farmerA.id);
    expect(await list(clerkB, `/farmers?after=${farmerA.id}`)).not.toContain(farmerA.id);
    expect(await list(clerkB, '/farmers')).toContain(farmerB.id);
    expect(await list(clerkA, '/plots')).toContain(plotA.id);
    expect(await list(clerkB, '/plots')).not.toContain(plotA.id);
    expect((await list(managerB, '/users')).sort()).toEqual([clerkB.id, managerB.id].sort());

    const device = await api.ok<{ id: string }>(managerA, 'POST', '/devices', {
      userId: clerkA.id,
      label: 'Synthetic phone',
    });
    expect(await list(managerA, '/devices')).toContain(device.id);
    expect(await list(managerB, '/devices')).toEqual([]);

    // Pages don't repeat or skip records.
    const first = await list(clerkA, '/farmers?limit=1');
    expect(first).toEqual([farmerA.id]);
    expect(await list(clerkA, `/farmers?limit=1&after=${first[0]}`)).toEqual([]);
  });

  it("cannot manage another cooperative's users or devices", async () => {
    const device = await api.ok<{ id: string }>(managerA, 'POST', '/devices', {
      userId: clerkA.id,
      label: 'Synthetic phone',
    });
    const statuses = [
      await api.call(managerB, 'POST', `/users/${clerkA.id}/deactivate`),
      await api.call(managerB, 'POST', '/devices', { userId: clerkA.id, label: 'Phone' }),
      await api.call(managerB, 'POST', `/devices/${device.id}/revoke`),
      await api.call(managerB, 'POST', '/users', {
        role: 'clerk',
        organisationId: managerA.organisationId,
        name: 'Synthetic Clerk',
        pin: PIN,
      }),
    ].map(({ statusCode }) => statusCode);

    expect(statuses).toEqual([404, 404, 404, 403]);
    const clerk = await api.db.user.findUniqueOrThrow({ where: { id: clerkA.id } });
    expect(clerk.active).toBe(true);
  });

  it('keeps cooperatives apart when two use the same member number', async () => {
    const memberNumber = unique('M');
    await api.farmer(clerkA, { memberNumber });
    await api.farmer(clerkB, { memberNumber });

    const duplicate = await api.call(clerkA, 'POST', '/farmers', api.farmerInput({ memberNumber }));
    expect(duplicate.statusCode).toBe(409);
  });
});

describe('roles', () => {
  let api: Harness;
  let users: Record<(typeof userRoles)[number], TestUser>;

  beforeAll(async () => {
    api = await Harness.start();
    const coop = await api.organisation();
    users = {
      clerk: await api.user('clerk', coop),
      coop_manager: await api.user('coop_manager', coop),
      processor: await api.user('processor', await api.organisation('processor')),
      exporter: await api.user('exporter', await api.organisation('exporter')),
      // In the same cooperative, so only the role can be what stops them.
      auditor: await api.user('auditor', coop),
      admin: await api.user('admin', null),
    };
  });
  afterAll(() => api.stop());

  const all = [...userRoles];
  const id = uuidv7();

  // Allowed roles get past the access check, to a 404 for a missing record, a 400 for an empty
  // body or a 200. Every other role must get a 403, and nobody can use it without signing in.
  it.each([
    ['GET', '/me', [...userRoles]],
    ['GET', '/consent-texts', ['clerk', 'coop_manager', 'admin']],
    ['GET', '/plots', ['clerk', 'coop_manager', 'admin']],
    ['GET', '/farmers', ['clerk', 'coop_manager', 'admin']],
    ['GET', `/farmers/${id}`, ['clerk', 'coop_manager', 'admin']],
    ['GET', `/farmers/${id}/plots`, ['clerk', 'coop_manager', 'admin']],
    ['GET', `/farmers/${id}/deliveries`, ['clerk', 'coop_manager', 'admin']],
    ['GET', `/plots/${id}`, ['clerk', 'coop_manager', 'admin']],
    ['GET', `/deliveries/${id}`, ['clerk', 'coop_manager', 'admin']],
    ['POST', '/farmers', ['clerk', 'coop_manager']],
    ['PATCH', `/farmers/${id}`, ['clerk', 'coop_manager']],
    ['POST', `/farmers/${id}/plots`, ['clerk', 'coop_manager']],
    ['POST', `/farmers/${id}/consents`, ['clerk', 'coop_manager']],
    ['POST', `/farmers/${id}/consents/withdraw`, ['clerk', 'coop_manager']],
    ['POST', '/deliveries', ['clerk', 'coop_manager']],
    ['GET', '/users', ['coop_manager', 'admin']],
    ['POST', '/users', ['coop_manager', 'admin']],
    ['POST', `/users/${id}/deactivate`, ['coop_manager', 'admin']],
    ['GET', '/devices', ['coop_manager', 'admin']],
    ['POST', '/devices', ['coop_manager', 'admin']],
    ['POST', `/devices/${id}/revoke`, ['coop_manager', 'admin']],
    ['GET', '/organisations', ['admin']],
    ['GET', '/deliveries', ['clerk', 'coop_manager', 'admin']],
    ['GET', '/plots/map', ['clerk', 'coop_manager', 'admin']],
    ['GET', '/lots', ['coop_manager', 'processor', 'exporter', 'auditor', 'admin']],
    ['GET', '/dispatches', ['coop_manager', 'processor', 'exporter', 'auditor', 'admin']],
    ['GET', '/flags', ['coop_manager', 'processor', 'exporter', 'admin']],
    ['GET', '/payments', ['coop_manager', 'admin']],
    ['POST', '/payments', ['coop_manager']],
    ['POST', '/payments/import', ['coop_manager']],
    ['GET', `/farmers/${id}/payments`, ['coop_manager', 'admin']],
    ['GET', '/metrics', ['coop_manager', 'processor', 'exporter', 'admin']],
    ['GET', '/metrics.csv', ['coop_manager', 'processor', 'exporter', 'admin']],
    ['POST', '/organisations', ['admin']],
  ] as const)('%s %s', async (method, url, allowed) => {
    const payload = method === 'GET' ? undefined : {};
    expect((await api.call(null, method, url, payload)).statusCode).toBe(401);
    for (const role of all) {
      const { statusCode } = await api.call(users[role], method, url, payload);
      if ((allowed as readonly string[]).includes(role)) {
        expect([200, 400, 404], role).toContain(statusCode);
      } else {
        expect(statusCode, role).toBe(403);
      }
    }
  });

  it('lets an admin set up a cooperative and its manager, who adds a clerk', async () => {
    const organisation = await api.ok<{ id: string }>(users.admin, 'POST', '/organisations', {
      type: 'cooperative',
      name: unique('Synthetic cooperative'),
      county: 'Nyeri',
    });
    const manager = {
      role: 'coop_manager',
      organisationId: organisation.id,
      name: 'Synthetic Manager',
      email: `${uuidv7()}@EXAMPLE.test`,
      password: PASSWORD,
    };
    const created = await api.ok<Record<string, unknown>>(users.admin, 'POST', '/users', manager);
    expect(created).toMatchObject({ email: manager.email.toLowerCase(), active: true });
    expect(Object.keys(created).filter((key) => /hash|password|pin/i.test(key))).toEqual([]);

    const login = await api.call(null, 'POST', '/auth/login', {
      email: manager.email,
      password: PASSWORD,
    });
    const token = login.json<{ accessToken: string }>().accessToken;
    const clerk = { role: 'clerk', organisationId: organisation.id, name: 'Clerk', pin: PIN };
    expect((await api.call({ token }, 'POST', '/users', clerk)).statusCode).toBe(201);

    // The same email can't be used twice, whatever its capitalisation.
    expect((await api.call(users.admin, 'POST', '/users', manager)).statusCode).toBe(409);
  });

  it('stops managers from adding anyone but clerks, and anyone from adding an admin', async () => {
    const { organisationId } = users.coop_manager;
    const manager = {
      role: 'coop_manager',
      organisationId,
      name: 'Synthetic Manager',
      email: `${uuidv7()}@example.test`,
      password: PASSWORD,
    };
    expect((await api.call(users.coop_manager, 'POST', '/users', manager)).statusCode).toBe(403);
    for (const user of [users.coop_manager, users.admin]) {
      const response = await api.call(user, 'POST', '/users', { ...manager, role: 'admin' });
      expect(response.statusCode).toBe(400);
    }
  });

  it('only adds roles to the right type of organisation', async () => {
    const clerk = {
      role: 'clerk',
      organisationId: users.exporter.organisationId,
      name: 'Synthetic Clerk',
      pin: PIN,
    };
    expect((await api.call(users.admin, 'POST', '/users', clerk)).statusCode).toBe(422);
  });

  it('stops managers from deactivating other managers, and anyone from deactivating themselves', async () => {
    const other = await api.user('coop_manager', users.coop_manager.organisationId);
    const deactivate = (user: TestUser, target: TestUser) =>
      api.call(user, 'POST', `/users/${target.id}/deactivate`);

    expect((await deactivate(users.coop_manager, other)).statusCode).toBe(404);
    expect((await deactivate(users.coop_manager, users.coop_manager)).statusCode).toBe(422);
    expect((await deactivate(users.admin, users.admin)).statusCode).toBe(422);
  });
});
