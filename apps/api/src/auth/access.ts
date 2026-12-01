import type { UserRole } from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { ChangeSource } from '../changes.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { forbidden, unauthenticated } from '../errors.js';

/** The signed-in user. Role and organisation are read from the database on every request. */
export interface Actor {
  readonly userId: string;
  readonly role: UserRole;
  /** Only admins can be without an organisation. */
  readonly organisationId: string | null;
  readonly deviceId: string | null;
  readonly sessionId: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Who can call the route. Every route must set this. */
    access?: 'public' | readonly UserRole[];
  }
  interface FastifyRequest {
    actor: Actor | null;
  }
}

const ISSUER = 'asili-trace-api';
const AUDIENCE = 'asili-trace';
const ALGORITHM = 'HS256';

const claimsSchema = z.object({ sub: z.uuid(), sid: z.uuid() });

/** The token only identifies the user and session, so role changes take effect straight away. */
export function signAccessToken(
  config: Pick<Config, 'JWT_SECRET' | 'ACCESS_TOKEN_TTL_SECONDS'>,
  userId: string,
  sessionId: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + config.ACCESS_TOKEN_TTL_SECONDS)
    .sign(config.JWT_SECRET);
}

async function authenticate(
  db: Db,
  config: Pick<Config, 'JWT_SECRET'>,
  header: string | undefined,
): Promise<Actor> {
  const token = /^Bearer ([\w.-]+)$/.exec(header ?? '')?.[1];
  if (!token) throw unauthenticated();

  const claims = await jwtVerify(token, config.JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: AUDIENCE,
    requiredClaims: ['exp', 'sub'],
  }).then(
    ({ payload }) => claimsSchema.safeParse(payload).data,
    () => undefined,
  );
  if (!claims) throw unauthenticated();

  const session = await db.session.findUnique({
    where: { id: claims.sid, userId: claims.sub },
    include: { user: true, device: true },
  });
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    !session.user.active ||
    session.device?.revokedAt
  ) {
    throw unauthenticated();
  }

  return {
    userId: session.userId,
    role: session.user.role,
    organisationId: session.user.organisationId,
    deviceId: session.deviceId,
    sessionId: session.id,
  };
}

/**
 * Checks access for every route before its body is read. A route that doesn't set `access` stops
 * the API from starting, so it can't be left open by mistake. Register this before any routes.
 */
export function registerAccessControl(
  app: FastifyInstance,
  db: Db,
  config: Pick<Config, 'JWT_SECRET'>,
): void {
  app.decorateRequest('actor', null);

  app.addHook('onRoute', (route) => {
    const onlyPreflight = [route.method].flat().every((method) => method === 'OPTIONS');
    if (!route.config?.access && !onlyPreflight) {
      throw new Error(`Route ${String(route.method)} ${route.url} must set config.access`);
    }
  });

  // Rate limits use onRequest. This runs after it, so failed attempts are counted too.
  app.addHook('preParsing', async (request) => {
    if (request.is404) return;
    const access = request.routeOptions.config.access;
    if (access === 'public') return;

    const actor = await authenticate(db, config, request.headers.authorization);
    if (!access?.includes(actor.role)) throw forbidden();
    request.actor = actor;
  });
}

/** The signed-in user. Throws on public routes, where there isn't one. */
export function actorOf(request: FastifyRequest): Actor {
  if (!request.actor) throw unauthenticated();
  return request.actor;
}

/** The signed-in user's cooperative. Only use this for roles that always have an organisation. */
export function cooperativeOf(actor: Actor): string {
  if (!actor.organisationId) throw forbidden();
  return actor.organisationId;
}

export function sourceOf(request: FastifyRequest): ChangeSource {
  return {
    userId: request.actor?.userId ?? null,
    deviceId: request.actor?.deviceId ?? null,
    requestId: request.id,
  };
}
