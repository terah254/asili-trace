import { SignJWT } from 'jose';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TokenPair } from '../../src/auth/sessions.js';
import { createFirstAdmin } from '../../src/admin.js';
import { Harness, PASSWORD, PIN, type TestUser } from './harness.js';

interface Device {
  id: string;
  secret: string;
}

describe('signing in', () => {
  let api: Harness;
  let cooperativeId: string;
  let manager: TestUser & { email: string };

  beforeAll(async () => {
    api = await Harness.start();
    cooperativeId = await api.organisation();
    manager = await api.user('coop_manager', cooperativeId);
  });
  afterAll(() => api.stop());

  const login = (email: string, password = PASSWORD) =>
    api.call(null, 'POST', '/auth/login', { email, password });

  const deviceLogin = (device: Device, pin = PIN, deviceSecret = device.secret) =>
    api.call(null, 'POST', '/auth/device-login', { deviceId: device.id, deviceSecret, pin });

  const refresh = (refreshToken: string) =>
    api.call(null, 'POST', '/auth/refresh', { refreshToken });

  const canRead = async (token: string) =>
    (await api.call({ token }, 'GET', '/farmers')).statusCode === 200;

  async function clerkWithDevice(): Promise<{ clerk: TestUser; device: Device }> {
    const clerk = await api.user('clerk', cooperativeId);
    const device = await api.ok<Device>(manager, 'POST', '/devices', {
      userId: clerk.id,
      label: 'Synthetic phone',
    });
    return { clerk, device };
  }

  const auditActions = async (userId: string) =>
    (
      await api.db.auditLog.findMany({
        where: {
          OR: [{ actorUserId: userId }, { entityId: userId }],
          action: { startsWith: 'auth.' },
        },
        orderBy: { id: 'asc' },
      })
    ).map(({ action }) => action);

  describe('with an email and password', () => {
    it('returns working tokens and stores only the refresh token hash', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const response = await login(user.email.toUpperCase());
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');

      const tokens = response.json<TokenPair>();
      expect(tokens.expiresIn).toBe(900);
      expect(await canRead(tokens.accessToken)).toBe(true);
      const rows = await api.db.$queryRaw<[{ count: number }]>`
        SELECT count(*)::int AS "count" FROM "refresh_token" t
        WHERE to_jsonb(t)::text LIKE ${`%${tokens.refreshToken}%`}`;
      expect(rows[0].count).toBe(0);
      expect(await auditActions(user.id)).toEqual(['auth.login']);
    });

    it('gives the same error for a wrong password, unknown email or inactive user', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const inactive = await api.user('coop_manager', cooperativeId);
      await api.db.user.update({ where: { id: inactive.id }, data: { active: false } });

      for (const response of [
        await login(user.email, 'wrong password'),
        await login(`${uuidv7()}@example.test`),
        await login(inactive.email),
      ]) {
        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({
          error: { code: 'unauthenticated', message: 'Sign in to use this endpoint' },
        });
      }
      expect(await auditActions(user.id)).toEqual(['auth.login_failed']);
    });

    it('locks the account after 5 wrong passwords, even when sent at the same time', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      await Promise.all(Array.from({ length: 8 }, () => login(user.email, 'wrong password')));

      const actions = await auditActions(user.id);
      expect(actions.filter((action) => action === 'auth.login_failed')).toHaveLength(5);
      expect(actions.filter((action) => action === 'auth.login_blocked')).toHaveLength(3);
      expect((await login(user.email)).statusCode).toBe(401);

      // Once the lock expires, the correct password works and resets the count.
      await api.db.user.update({
        where: { id: user.id },
        data: { lockedUntil: new Date(Date.now() - 1000) },
      });
      expect((await login(user.email)).statusCode).toBe(200);
      expect(await api.db.user.findUnique({ where: { id: user.id } })).toMatchObject({
        failedLogins: 0,
        lockedUntil: null,
      });
    });

    it('still works if the fifth attempt is correct', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      for (let i = 0; i < 4; i += 1) await login(user.email, 'wrong password');
      expect((await login(user.email)).statusCode).toBe(200);
      expect((await login(user.email)).statusCode).toBe(200);
    });
  });

  describe('with a registered phone and PIN', () => {
    it('works, and records the phone on sessions, plots and events', async () => {
      const { clerk, device } = await clerkWithDevice();
      const response = await deviceLogin(device);
      expect(response.statusCode).toBe(200);

      const staff = { ...clerk, token: response.json<TokenPair>().accessToken };
      const farmer = await api.farmer(staff);
      const plot = await api.plot(staff, farmer);
      expect(plot.captureDeviceId).toBe(device.id);
      const event = await api.db.event.findFirstOrThrow({
        where: { entityId: plot.id, type: 'plot.mapped' },
      });
      expect(event.canonicalPayload).toMatchObject({
        actor: { user: clerk.id, device: device.id },
      });
    });

    it('needs the right PIN, secret and phone', async () => {
      const { device } = await clerkWithDevice();
      const { device: other } = await clerkWithDevice();
      for (const response of [
        await deviceLogin(device, '000000'),
        await deviceLogin(device, PIN, 'wrong secret'),
        await deviceLogin(device, PIN, other.secret),
        await deviceLogin({ ...device, id: uuidv7() }),
      ]) {
        expect(response.statusCode).toBe(401);
      }
    });

    it('never stores the secret and only shows it once', async () => {
      const { device } = await clerkWithDevice();
      const row = await api.db.device.findUniqueOrThrow({ where: { id: device.id } });
      expect(JSON.stringify(row)).not.toContain(device.secret);
      const list = await api.call(manager, 'GET', '/devices');
      expect(list.body).toContain(device.id);
      expect(list.body).not.toMatch(/secret/i);
    });

    it('locks after 5 wrong PINs, but only if the secret is right', async () => {
      const { clerk, device } = await clerkWithDevice();
      for (let i = 0; i < 6; i += 1) await deviceLogin(device, PIN, 'wrong secret');
      expect((await deviceLogin(device)).statusCode).toBe(200);

      for (let i = 0; i < 5; i += 1) await deviceLogin(device, '000000');
      expect((await deviceLogin(device)).statusCode).toBe(401);
      const user = await api.db.user.findUniqueOrThrow({ where: { id: clerk.id } });
      expect(user.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    });

    it('stops working straight away when the phone is revoked', async () => {
      const { device } = await clerkWithDevice();
      const tokens = (await deviceLogin(device)).json<TokenPair>();
      expect(await canRead(tokens.accessToken)).toBe(true);

      const revoke = () => api.call(manager, 'POST', `/devices/${device.id}/revoke`);
      expect((await revoke()).statusCode).toBe(204);
      expect((await revoke()).statusCode).toBe(204);

      expect(await canRead(tokens.accessToken)).toBe(false);
      expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
      expect((await deviceLogin(device)).statusCode).toBe(401);
      // Revoking it again changed nothing, so there's still only one event.
      const events = await api.db.event.count({
        where: { entityId: device.id, type: 'device.revoked' },
      });
      expect(events).toBe(1);
    });

    it('only registers phones for active clerks', async () => {
      const register = (userId: string) =>
        api.call(manager, 'POST', '/devices', { userId, label: 'Synthetic phone' });
      const clerk = await api.user('clerk', cooperativeId);
      await api.db.user.update({ where: { id: clerk.id }, data: { active: false } });

      expect((await register(clerk.id)).statusCode).toBe(404);
      expect((await register(manager.id)).statusCode).toBe(404);
    });
  });

  describe('refresh tokens', () => {
    it('can each be used once, and reusing one ends the whole session', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const first = (await login(user.email)).json<TokenPair>();
      const second = (await refresh(first.refreshToken)).json<TokenPair>();
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect(await canRead(second.accessToken)).toBe(true);

      expect((await refresh(first.refreshToken)).statusCode).toBe(401);
      // The new tokens stop working too, because we can't tell who stole the old one.
      expect((await refresh(second.refreshToken)).statusCode).toBe(401);
      expect(await canRead(second.accessToken)).toBe(false);
      expect(await auditActions(user.id)).toEqual([
        'auth.login',
        'auth.refresh',
        'auth.refresh_token_reused',
      ]);
    });

    it('only work for one of several simultaneous requests', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const { refreshToken } = (await login(user.email)).json<TokenPair>();
      const responses = await Promise.all(Array.from({ length: 4 }, () => refresh(refreshToken)));
      const statuses = responses.map(({ statusCode }) => statusCode).sort();
      expect(statuses).toEqual([200, 401, 401, 401]);
    });

    it('stop working after signing out, along with the access token', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const tokens = (await login(user.email)).json<TokenPair>();
      const logout = () =>
        api.call(null, 'POST', '/auth/logout', { refreshToken: tokens.refreshToken });

      expect((await logout()).statusCode).toBe(204);
      expect((await logout()).statusCode).toBe(204);
      expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
      expect(await canRead(tokens.accessToken)).toBe(false);
      expect(await auditActions(user.id)).toEqual(['auth.login', 'auth.logout']);
    });

    it('do not extend the session, which has a fixed end date', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const tokens = (await login(user.email)).json<TokenPair>();
      await api.db.session.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(await canRead(tokens.accessToken)).toBe(false);
      expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
    });

    it('are refused if unknown', async () => {
      expect((await refresh('unknown')).statusCode).toBe(401);
    });
  });

  describe('access tokens', () => {
    it('stop working straight away when a user is deactivated', async () => {
      const clerk = await api.user('clerk', cooperativeId);
      const deactivate = () => api.call(manager, 'POST', `/users/${clerk.id}/deactivate`);
      expect(await canRead(clerk.token)).toBe(true);
      expect((await deactivate()).statusCode).toBe(204);
      expect((await deactivate()).statusCode).toBe(204);
      expect(await canRead(clerk.token)).toBe(false);
      const events = await api.db.event.count({
        where: { entityId: clerk.id, type: 'user.deactivated' },
      });
      expect(events).toBe(1);
    });

    it('are refused for a disabled user or phone, even if the session was not ended', async () => {
      // Changes the database directly, so only the check on each request can refuse access.
      const { clerk, device } = await clerkWithDevice();
      const tokens = (await deviceLogin(device)).json<TokenPair>();
      const setActive = (active: boolean) =>
        api.db.user.update({ where: { id: clerk.id }, data: { active } });
      expect(await canRead(tokens.accessToken)).toBe(true);

      await setActive(false);
      expect(await canRead(tokens.accessToken)).toBe(false);
      await setActive(true);
      expect(await canRead(tokens.accessToken)).toBe(true);

      await api.db.device.update({ where: { id: device.id }, data: { revokedAt: new Date() } });
      expect(await canRead(tokens.accessToken)).toBe(false);
      expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
    });

    it('use the current role, not the role from when the user signed in', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      expect((await api.call(user, 'GET', '/users')).statusCode).toBe(200);
      await api.db.user.update({ where: { id: user.id }, data: { role: 'auditor' } });
      expect((await api.call(user, 'GET', '/users')).statusCode).toBe(403);
    });

    it('are refused if expired, forged or meant for something else', async () => {
      const user = await api.user('coop_manager', cooperativeId);
      const session = await api.db.session.findFirstOrThrow({ where: { userId: user.id } });
      const other = await api.user('coop_manager', cooperativeId);

      interface Options {
        alg?: string;
        key?: Uint8Array;
        issuer?: string;
        audience?: string;
        subject?: string;
        expires?: string | null;
      }
      const sign = (options: Options = {}) => {
        const token = new SignJWT({ sid: session.id })
          .setProtectedHeader({ alg: options.alg ?? 'HS256' })
          .setSubject(options.subject ?? user.id)
          .setIssuer(options.issuer ?? 'asili-trace-api')
          .setAudience(options.audience ?? 'asili-trace');
        if (options.expires !== null) token.setExpirationTime(options.expires ?? '5m');
        return token.sign(options.key ?? api.config.JWT_SECRET);
      };
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const claims = {
        sid: session.id,
        sub: user.id,
        iss: 'asili-trace-api',
        aud: 'asili-trace',
        exp: Math.floor(Date.now() / 1000) + 300,
      };

      // Shows that the helper makes valid tokens, so each failure below has the expected cause.
      expect(await canRead(await sign())).toBe(true);
      const refused: Record<string, string> = {
        expired: await sign({ expires: '-1m' }),
        'no expiry': await sign({ expires: null }),
        'wrong key': await sign({ key: new Uint8Array(32).fill(7) }),
        'wrong algorithm': await sign({ alg: 'HS512' }),
        'wrong issuer': await sign({ issuer: 'someone-else' }),
        'wrong audience': await sign({ audience: 'something-else' }),
        "another user's session": await sign({ subject: other.id }),
        unsigned: `${encode({ alg: 'none' })}.${encode(claims)}.`,
        empty: '',
      };
      for (const [name, token] of Object.entries(refused)) {
        const response = await api.call({ token }, 'GET', '/farmers');
        expect(response.statusCode, name).toBe(401);
      }
    });
  });

  it('creates an admin on the command line only when no admin is active', async () => {
    const input = { email: `${uuidv7()}@Example.test`, password: PASSWORD, name: 'Admin' };
    const create = () => createFirstAdmin(api.db, api.privacy, input);

    // Rolled back below, so admins used by other test files stay active. It uses one snapshot for
    // the whole transaction, so admins other test files create meanwhile can't appear in it.
    const rollback = new Error('rollback');
    await expect(
      api.db.$transaction(
        async (tx) => {
          await tx.user.updateMany({ where: { role: 'admin' }, data: { active: false } });
          // Runs inside this transaction instead of starting its own.
          const db = { $transaction: (run: (inner: typeof tx) => unknown) => run(tx) };
          const id = await createFirstAdmin(db as unknown as typeof api.db, api.privacy, input);
          expect(await tx.user.findUnique({ where: { id } })).toMatchObject({
            role: 'admin',
            organisationId: null,
            email: input.email.toLowerCase(),
          });
          expect(await tx.event.count({ where: { entityId: id, type: 'user.created' } })).toBe(1);
          throw rollback;
        },
        { isolationLevel: 'RepeatableRead' },
      ),
    ).rejects.toBe(rollback);

    await api.user('admin', null);
    await expect(create()).rejects.toThrow('There is already an active admin');
    await expect(
      createFirstAdmin(api.db, api.privacy, { ...input, password: 'too short' }),
    ).rejects.toThrow();
  });
});
