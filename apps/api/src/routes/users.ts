import {
  createUserSchema,
  registerDeviceSchema,
  sha256Hex,
  type JsonValue,
  type OrganisationType,
  type UserRole,
  userRoles,
} from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { actorOf, cooperativeOf, sourceOf, type Actor } from '../auth/access.js';
import { hashSecret, randomToken } from '../auth/secrets.js';
import { revokeSessions } from '../auth/sessions.js';
import { recordChange } from '../changes.js';
import type { AppContext } from '../context.js';
import { forbidden, notFound, unprocessable } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { Privacy } from '../privacy.js';
import { idParam, pageQuery } from './common.js';

const MANAGERS = ['coop_manager', 'admin'] as const;

/** The organisation types each role can belong to. Admins are created on the command line. */
const ORGANISATION_TYPES: Record<Exclude<UserRole, 'admin'>, readonly OrganisationType[]> = {
  clerk: ['cooperative'],
  coop_manager: ['cooperative'],
  processor: ['processor'],
  exporter: ['exporter'],
  auditor: ['cooperative', 'processor', 'exporter', 'importer'],
};

const publicUserFields = {
  id: true,
  organisationId: true,
  role: true,
  name: true,
  email: true,
  active: true,
  createdAt: true,
} as const;

/** Managers can only see people in their own cooperative. */
function inScope(actor: Actor): { organisationId?: string } {
  return actor.role === 'admin' ? {} : { organisationId: cooperativeOf(actor) };
}

/** Managers can only change clerks in their own cooperative. Admins can change anyone. */
function manageable(actor: Actor): Prisma.UserWhereInput {
  return actor.role === 'admin' ? {} : { ...inScope(actor), role: 'clerk' };
}

export function userSnapshot(
  privacy: Privacy,
  user: {
    organisationId: string | null;
    role: UserRole;
    name: string;
    email: string | null;
    active: boolean;
  },
): Record<string, JsonValue> {
  return {
    organisationId: user.organisationId,
    role: user.role,
    nameHmac: privacy.hmac(user.name),
    emailHmac: user.email === null ? null : privacy.hmac(user.email),
    active: user.active,
  };
}

const deviceSnapshot = (device: { userId: string; revokedAt: Date | null }) => ({
  userId: device.userId,
  revokedAt: device.revokedAt?.toISOString() ?? null,
});

export function registerUserRoutes(app: FastifyInstance, { db, privacy }: AppContext): void {
  const options = { config: { access: MANAGERS } };

  /** The signed-in user, their organisation and their phone, if they signed in with one. */
  app.get('/me', { config: { access: userRoles } }, async (request) => {
    const actor = actorOf(request);
    const user = await db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: {
        ...publicUserFields,
        organisation: { select: { id: true, type: true, name: true, county: true } },
      },
    });
    return { ...user, deviceId: actor.deviceId };
  });

  app.post('/users', options, async (request, reply) => {
    const actor = actorOf(request);
    const body = createUserSchema.parse(request.body);
    if (
      actor.role !== 'admin' &&
      (body.role !== 'clerk' || body.organisationId !== cooperativeOf(actor))
    ) {
      throw forbidden();
    }

    const organisation = await db.organisation.findUnique({ where: { id: body.organisationId } });
    if (!organisation || !ORGANISATION_TYPES[body.role].includes(organisation.type)) {
      throw unprocessable('wrong_organisation', 'This role cannot belong to this organisation');
    }

    const credentials =
      body.role === 'clerk'
        ? { pinHash: await hashSecret(body.pin) }
        : { email: body.email, passwordHash: await hashSecret(body.password) };

    const user = await db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          id: uuidv7(),
          organisationId: body.organisationId,
          role: body.role,
          name: body.name,
          ...credentials,
        },
        select: publicUserFields,
      });
      await recordChange(tx, sourceOf(request), {
        action: 'user.created',
        entity: { type: 'user', id: created.id },
        organisationId: created.organisationId,
        after: userSnapshot(privacy, created),
      });
      return created;
    });
    return reply.code(201).send(user);
  });

  app.get('/users', options, async (request) => {
    const { where, page } = pageQuery(request);
    const items = await db.user.findMany({
      where: { ...where, ...inScope(actorOf(request)) },
      ...page,
      select: publicUserFields,
    });
    return { items };
  });

  app.post('/users/:id/deactivate', options, async (request, reply) => {
    const actor = actorOf(request);
    const id = idParam(request);
    if (id === actor.userId) {
      throw unprocessable('own_account', 'You cannot deactivate your own account');
    }

    await db.$transaction(async (tx) => {
      const user = await tx.user.findFirst({ where: { ...manageable(actor), id } });
      if (!user) throw notFound();

      const { count } = await tx.user.updateMany({
        where: { id, active: true },
        data: { active: false },
      });
      if (count === 0) return;

      await revokeSessions(tx, { userId: id });
      await recordChange(tx, sourceOf(request), {
        action: 'user.deactivated',
        entity: { type: 'user', id },
        organisationId: user.organisationId,
        before: userSnapshot(privacy, { ...user, active: true }),
        after: userSnapshot(privacy, { ...user, active: false }),
      });
    });
    return reply.code(204).send();
  });

  /** Registers a clerk's phone. The secret is only shown in this response. */
  app.post('/devices', options, async (request, reply) => {
    const actor = actorOf(request);
    const body = registerDeviceSchema.parse(request.body);
    const secret = randomToken();

    const device = await db.$transaction(async (tx) => {
      const clerk = await tx.user.findFirst({
        where: { ...manageable(actor), id: body.userId, role: 'clerk', active: true },
      });
      if (!clerk?.organisationId) throw notFound();

      const created = await tx.device.create({
        data: {
          id: uuidv7(),
          organisationId: clerk.organisationId,
          userId: clerk.id,
          label: body.label,
          secretHash: sha256Hex(secret),
          registeredById: actor.userId,
        },
      });
      await recordChange(tx, sourceOf(request), {
        action: 'device.registered',
        entity: { type: 'device', id: created.id },
        organisationId: created.organisationId,
        after: deviceSnapshot(created),
      });
      return created;
    });
    return reply.code(201).send({ id: device.id, userId: device.userId, secret });
  });

  app.get('/devices', options, async (request) => {
    const { where, page } = pageQuery(request);
    const items = await db.device.findMany({
      where: { ...where, ...inScope(actorOf(request)) },
      ...page,
      select: {
        id: true,
        organisationId: true,
        userId: true,
        label: true,
        revokedAt: true,
        createdAt: true,
      },
    });
    return { items };
  });

  app.post('/devices/:id/revoke', options, async (request, reply) => {
    const id = idParam(request);

    await db.$transaction(async (tx) => {
      const device = await tx.device.findFirst({ where: { ...inScope(actorOf(request)), id } });
      if (!device) throw notFound();

      const revokedAt = new Date();
      const { count } = await tx.device.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt },
      });
      if (count === 0) return;

      await revokeSessions(tx, { deviceId: id });
      await recordChange(tx, sourceOf(request), {
        action: 'device.revoked',
        entity: { type: 'device', id },
        organisationId: device.organisationId,
        before: deviceSnapshot({ ...device, revokedAt: null }),
        after: deviceSnapshot({ ...device, revokedAt }),
      });
    });
    return reply.code(204).send();
  });
}
