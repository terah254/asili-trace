import {
  canonicalJson,
  idempotencyKeySchema,
  sha256Hex,
  type JsonValue,
} from '@asili-trace/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { actorOf } from './auth/access.js';
import type { Tx } from './db.js';
import { unprocessable } from './errors.js';

export interface Outcome {
  /** The record the request created or changed. */
  readonly entityId: string;
  /** True if this key was used before, so nothing was done this time. */
  readonly replayed: boolean;
}

/**
 * Runs `change` at most once for each `Idempotency-Key` header, so the field app can resend a
 * request whose response it didn't receive. A request without the header always runs.
 *
 * Call this first in the transaction, before taking any other lock. If a request with the same
 * key is still in progress, PostgreSQL makes this one wait for it, then returns its record.
 * Because the key is saved in the same transaction as the change, there can't be a key without a
 * change, or a change without its key.
 */
export async function runOnce(
  tx: Tx,
  request: FastifyRequest,
  reply: FastifyReply,
  operation: string,
  change: () => Promise<string>,
): Promise<Outcome> {
  const header = request.headers['idempotency-key'];
  if (header === undefined) return { entityId: await change(), replayed: false };

  const key = idempotencyKeySchema.parse(header);
  const userId = actorOf(request).userId;
  const requestHash = sha256Hex(
    canonicalJson({
      // Fastify's params object isn't a plain object, which canonicalJson refuses.
      params: { ...(request.params as Record<string, string>) },
      body: (request.body ?? null) as JsonValue,
    }),
  );

  const inserted = await tx.$queryRaw<unknown[]>`
    INSERT INTO "idempotency_key" ("user_id", "key", "operation", "request_hash", "updated_at")
    VALUES (${userId}::uuid, ${key}::uuid, ${operation}, ${requestHash}, now())
    ON CONFLICT DO NOTHING
    RETURNING "key"`;

  if (inserted.length === 0) {
    const used = await tx.idempotencyKey.findUniqueOrThrow({
      where: { userId_key: { userId, key } },
    });
    if (used.operation !== operation || used.requestHash !== requestHash) {
      throw unprocessable(
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different request',
      );
    }
    if (!used.entityId) throw new Error('A saved idempotency key has no record');
    reply.header('idempotent-replayed', 'true');
    return { entityId: used.entityId, replayed: true };
  }

  const entityId = await change();
  await tx.idempotencyKey.update({
    where: { userId_key: { userId, key } },
    data: { entityId },
  });
  return { entityId, replayed: false };
}
