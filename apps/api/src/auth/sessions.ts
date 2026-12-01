import { sha256Hex } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { recordAudit, type ChangeSource } from '../changes.js';
import type { Config } from '../config.js';
import type { Db, Tx } from '../db.js';
import { unauthenticated } from '../errors.js';
import { signAccessToken } from './access.js';
import { randomToken, tokenMatches, verifySecret } from './secrets.js';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const DAY_MS = 24 * 60 * 60 * 1000;

type TokenConfig = Pick<
  Config,
  'JWT_SECRET' | 'ACCESS_TOKEN_TTL_SECONDS' | 'REFRESH_TOKEN_TTL_DAYS'
>;

export interface TokenPair {
  accessToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  refreshToken: string;
}

interface Account {
  readonly id: string;
  readonly organisationId: string | null;
  readonly secretHash: string | null;
}

export async function loginWithPassword(
  db: Db,
  config: TokenConfig,
  source: ChangeSource,
  credentials: { email: string; password: string },
): Promise<TokenPair> {
  const user = await db.user.findUnique({ where: { email: credentials.email } });
  const account = user && {
    id: user.id,
    organisationId: user.organisationId,
    secretHash: user.passwordHash,
  };
  return login(db, config, source, account, credentials.password, null);
}

/** Needs the registered phone's secret as well as the clerk's PIN. */
export async function loginWithDevice(
  db: Db,
  config: TokenConfig,
  source: ChangeSource,
  credentials: { deviceId: string; deviceSecret: string; pin: string },
): Promise<TokenPair> {
  const device = await db.device.findUnique({
    where: { id: credentials.deviceId },
    include: { user: true },
  });
  // Without the phone's secret, nobody can guess PINs or lock the clerk out.
  const trusted =
    device && !device.revokedAt && tokenMatches(credentials.deviceSecret, device.secretHash);
  const account = trusted
    ? {
        id: device.user.id,
        organisationId: device.user.organisationId,
        secretHash: device.user.pinHash,
      }
    : null;
  return login(db, config, source, account, credentials.pin, credentials.deviceId);
}

async function login(
  db: Db,
  config: TokenConfig,
  source: ChangeSource,
  account: Account | null,
  secret: string,
  deviceId: string | null,
): Promise<TokenPair> {
  // Count the attempt before checking it, so simultaneous guesses can't get past the limit.
  const allowed = account !== null && (await countAttempt(db, account.id));
  const correct = await verifySecret(allowed ? account.secretHash : null, secret);

  if (!account || !correct) {
    if (account) {
      await recordAudit(db, source, {
        action: allowed ? 'auth.login_failed' : 'auth.login_blocked',
        entity: { type: 'user', id: account.id },
        organisationId: account.organisationId,
      });
    }
    throw unauthenticated();
  }

  return db.$transaction(async (tx) => {
    // Check the account and phone again: either could have been disabled during the PIN check.
    const { count } = await tx.user.updateMany({
      where: { id: account.id, active: true },
      data: { failedLogins: 0, lockedUntil: null },
    });
    const deviceActive =
      deviceId === null ||
      (await tx.device.count({ where: { id: deviceId, revokedAt: null } })) > 0;
    if (count !== 1 || !deviceActive) throw unauthenticated();

    const session = await tx.session.create({
      data: {
        id: uuidv7(),
        userId: account.id,
        deviceId,
        expiresAt: new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * DAY_MS),
      },
    });
    await recordAudit(
      tx,
      { ...source, userId: account.id, deviceId },
      {
        action: 'auth.login',
        entity: { type: 'session', id: session.id },
        organisationId: account.organisationId,
      },
    );
    return issueTokens(tx, config, account.id, session.id);
  });
}

/** Returns false if the account is inactive or locked. Reaching the limit locks it. */
async function countAttempt(db: Db, userId: string): Promise<boolean> {
  const updated = await db.$executeRaw`
    UPDATE "user" SET
      "failed_logins" = CASE WHEN "locked_until" IS NULL THEN "failed_logins" + 1 ELSE 1 END,
      "locked_until" = CASE
        WHEN "locked_until" IS NULL AND "failed_logins" + 1 >= ${MAX_FAILED_LOGINS}::int
          THEN now() + make_interval(mins => ${LOCK_MINUTES}::int)
        ELSE NULL
      END,
      "updated_at" = now()
    WHERE "id" = ${userId}::uuid
      AND "active"
      AND ("locked_until" IS NULL OR "locked_until" <= now())`;
  return updated === 1;
}

/**
 * Exchanges a refresh token for a new pair. Each token works once. If a used token comes back, it
 * may have been stolen, so the whole session ends and the user has to sign in again.
 */
export async function refreshTokens(
  db: Db,
  config: TokenConfig,
  source: ChangeSource,
  refreshToken: string,
): Promise<TokenPair> {
  const tokenHash = sha256Hex(refreshToken);

  // Returns null instead of throwing, because an exception would undo the revocation.
  const tokens = await db.$transaction(async (tx) => {
    const now = new Date();
    // Updating only an unused token means that just one of several simultaneous requests can win.
    const { count } = await tx.refreshToken.updateMany({
      where: { tokenHash, usedAt: null },
      data: { usedAt: now },
    });
    const token = await tx.refreshToken.findUnique({
      where: { tokenHash },
      include: { session: { include: { user: true, device: true } } },
    });
    if (!token) return null;

    const { session } = token;
    const entry = {
      entity: { type: 'session', id: session.id },
      organisationId: session.user.organisationId,
    };
    const sessionSource = { ...source, userId: session.userId, deviceId: session.deviceId };

    if (count === 0) {
      const revoked = await tx.session.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: now },
      });
      if (revoked.count > 0) {
        await recordAudit(tx, sessionSource, { ...entry, action: 'auth.refresh_token_reused' });
      }
      return null;
    }
    if (
      session.revokedAt ||
      session.expiresAt <= now ||
      !session.user.active ||
      session.device?.revokedAt
    ) {
      return null;
    }

    await recordAudit(tx, sessionSource, { ...entry, action: 'auth.refresh' });
    return issueTokens(tx, config, session.userId, session.id);
  });

  if (!tokens) throw unauthenticated();
  return tokens;
}

export async function logout(db: Db, source: ChangeSource, refreshToken: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const token = await tx.refreshToken.findUnique({
      where: { tokenHash: sha256Hex(refreshToken) },
      include: { session: { include: { user: true } } },
    });
    if (!token) return;

    const { session } = token;
    const { count } = await tx.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count > 0) {
      await recordAudit(
        tx,
        { ...source, userId: session.userId, deviceId: session.deviceId },
        {
          action: 'auth.logout',
          entity: { type: 'session', id: session.id },
          organisationId: session.user.organisationId,
        },
      );
    }
  });
}

/** Ends every active session for a user or a phone. */
export async function revokeSessions(
  tx: Tx,
  where: { userId: string } | { deviceId: string },
): Promise<void> {
  await tx.session.updateMany({
    where: { ...where, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

async function issueTokens(
  tx: Tx,
  config: TokenConfig,
  userId: string,
  sessionId: string,
): Promise<TokenPair> {
  const refreshToken = randomToken();
  await tx.refreshToken.create({
    data: { id: uuidv7(), sessionId, tokenHash: sha256Hex(refreshToken) },
  });
  return {
    accessToken: await signAccessToken(config, userId, sessionId),
    expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
    refreshToken,
  };
}
