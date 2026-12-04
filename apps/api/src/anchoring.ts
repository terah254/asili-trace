import { buildMerkleTree, formatAnchorMessage } from '@asili-trace/shared';
import type { FastifyBaseLogger } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { recordChange, type ChangeSource } from './changes.js';
import type { Config } from './config.js';
import type { Db, Tx } from './db.js';
import { Prisma, type AnchorTopic } from './generated/prisma/client.js';
import {
  errorCode,
  hieroGateway,
  mirrorNode,
  type HederaGateway,
  type MirrorNode,
} from './hedera.js';

// Anchors events on Hedera (SPEC section 7.2). Every few seconds the worker:
//  1. creates a topic for each organisation that has events but no topic yet, and one for
//     platform events;
//  2. every ANCHOR_INTERVAL_SECONDS, puts each owner's new events, oldest first, into batches,
//     with a Merkle proof for each event;
//  3. posts each batch's root to its topic, trying again with growing delays if that fails;
//  4. confirms each posted batch through the mirror node and saves its consensus time;
//  5. logs an alert if a batch is still not confirmed 30 minutes after it was made.
// Hedera and the mirror node are only called outside database transactions.

export interface Anchoring {
  readonly db: Db;
  readonly gateway: HederaGateway;
  readonly mirror: MirrorNode;
  readonly log: FastifyBaseLogger;
  /**
   * Limits the job to these owners: organisation IDs, and null for platform events. Tests use it
   * because they share one database. Unset means everyone.
   */
  readonly owners?: readonly (string | null)[];
}

/** Newer events are left for the next run, because their transaction may not have committed. */
export const SETTLE_MS = 30_000;
/** Keeps each batch's transaction, and its proofs, small. */
export const MAX_BATCH_EVENTS = 2_000;
/** SPEC section 7.2: alert if a batch stays unconfirmed for more than 30 minutes. */
export const ALERT_AFTER_MS = 30 * 60_000;
/** How often the worker checks for batches to post or confirm. */
export const TICK_MS = 10_000;
/** A worker that claims a batch has this long to post or confirm it before another may. */
const CLAIM_MS = 5 * 60_000;
const CLAIM_LIMIT = 10;

/** After the nth failed attempt: 30 seconds, then twice as long each time, up to 30 minutes. */
export const retryDelayMs = (attempts: number) =>
  Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);

/** Mirror nodes usually have a message within seconds. Wait longer the longer it's been. */
const confirmDelayMs = (waitedMs: number) => Math.min(Math.max(5_000, waitedMs), 5 * 60_000);

const PLATFORM: ChangeSource = { userId: null, deviceId: null, requestId: null };

/** SQL that limits a query to the configured owners. */
function ownerFilter(owners: Anchoring['owners'], column: Prisma.Sql): Prisma.Sql {
  if (!owners) return Prisma.sql`TRUE`;
  const ids = owners.filter((owner): owner is string => owner !== null);
  const parts = [
    ...(ids.length > 0 ? [Prisma.sql`${column} = ANY(${ids}::uuid[])`] : []),
    ...(owners.includes(null) ? [Prisma.sql`${column} IS NULL`] : []),
  ];
  return parts.length > 0 ? Prisma.sql`(${Prisma.join(parts, ' OR ')})` : Prisma.sql`FALSE`;
}

const later = (now: Date, ms: number) => new Date(now.getTime() + ms);

/** Step 1. Returns how many topics were created. */
export async function ensureTopics(anchoring: Anchoring, now: Date): Promise<number> {
  const { db, gateway, log } = anchoring;
  const owners = await db.$queryRaw<{ organisation_id: string | null }[]>`
    SELECT DISTINCT "event"."organisation_id"
    FROM "event"
    WHERE "event"."anchor_batch_id" IS NULL
      AND "event"."created_at" < ${later(now, -SETTLE_MS)}
      AND ${ownerFilter(anchoring.owners, Prisma.raw('"event"."organisation_id"'))}
      AND NOT EXISTS (
        SELECT 1 FROM "anchor_topic"
        WHERE "anchor_topic"."network" = ${gateway.network}
          AND "anchor_topic"."organisation_id" IS NOT DISTINCT FROM "event"."organisation_id"
      )`;

  let created = 0;
  for (const { organisation_id: organisationId } of owners) {
    let topicId: string | null = null;
    try {
      // The memo is public. An organisation's ID isn't personal data.
      ({ topicId } = await gateway.createTopic(
        `Asili Trace anchors: ${organisationId ?? 'platform'}`,
      ));
      const id = uuidv7();
      const network = gateway.network;
      await db.$transaction(async (tx) => {
        await tx.anchorTopic.create({ data: { id, network, organisationId, topicId: topicId! } });
        await recordChange(tx, PLATFORM, {
          action: 'anchor_topic.created',
          entity: { type: 'anchor_topic', id },
          organisationId,
          after: { network, topicId: topicId! },
        });
      });
      created += 1;
      log.info({ organisationId, topicId, network }, 'created a Hedera topic');
    } catch (error) {
      // If the topic was created but not saved, for example because another worker saved one
      // first, it stays unused. Its ID is logged so that can be checked.
      log.error(
        { organisationId, topicId, error: errorCode(error) },
        'could not set up a Hedera topic',
      );
    }
  }
  return created;
}

/** Puts up to MAX_BATCH_EVENTS of a topic's settled events into a new batch, in one transaction. */
async function createBatch(
  tx: Tx,
  topic: AnchorTopic,
  now: Date,
): Promise<{ id: string; eventCount: number } | null> {
  const settledBefore = later(now, -SETTLE_MS);
  const owner =
    topic.organisationId === null
      ? Prisma.sql`"organisation_id" IS NULL`
      : Prisma.sql`"organisation_id" = ${topic.organisationId}::uuid`;
  // SKIP LOCKED lets two workers run at once without putting an event in two batches.
  const events = await tx.$queryRaw<{ id: string; event_hash: string; created_at: Date }[]>`
    SELECT "id", "event_hash", "created_at"
    FROM "event"
    WHERE "anchor_batch_id" IS NULL AND ${owner} AND "created_at" < ${settledBefore}
    ORDER BY "created_at", "id"
    LIMIT ${MAX_BATCH_EVENTS}
    FOR UPDATE SKIP LOCKED`;
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) return null;

  const tree = buildMerkleTree(events.map((event) => event.event_hash));
  const id = uuidv7();
  const message = formatAnchorMessage({
    v: 1,
    batch: id,
    root: tree.root,
    n: events.length,
    from: first.created_at.toISOString(),
    to: last.created_at.toISOString(),
  });
  await tx.anchorBatch.create({
    data: {
      id,
      anchorTopicId: topic.id,
      merkleRoot: tree.root,
      eventCount: events.length,
      firstEventAt: first.created_at,
      lastEventAt: last.created_at,
      message,
      nextAttemptAt: now,
      createdAt: now,
    },
  });
  await tx.$executeRaw`
    UPDATE "event" SET "anchor_batch_id" = ${id}::uuid, "updated_at" = now()
    WHERE "id" = ANY(${events.map((event) => event.id)}::uuid[])`;
  await tx.eventProof.createMany({
    data: events.map((event, index) => ({
      eventId: event.id,
      anchorBatchId: id,
      leafIndex: index,
      proof: tree.proofs[index] as unknown as Prisma.InputJsonArray,
    })),
  });
  return { id, eventCount: events.length };
}

/** Step 2. Returns how many batches were created. */
export async function createBatches(anchoring: Anchoring, now: Date): Promise<number> {
  const { db, gateway, log, owners } = anchoring;
  const ids = owners?.filter((owner): owner is string => owner !== null) ?? [];
  const topics = await db.anchorTopic.findMany({
    where: {
      network: gateway.network,
      ...(owners
        ? {
            OR: [
              { organisationId: { in: ids } },
              ...(owners.includes(null) ? [{ organisationId: null }] : []),
            ],
          }
        : {}),
    },
  });

  let created = 0;
  for (const topic of topics) {
    for (;;) {
      const batch = await db.$transaction((tx) => createBatch(tx, topic, now));
      if (!batch) break;
      created += 1;
      log.info({ batchId: batch.id, topicId: topic.topicId, ...batch }, 'created an anchor batch');
    }
  }
  return created;
}

interface ClaimedBatch {
  id: string;
  message: string;
  attempts: number;
  sequence_number: bigint | null;
  submitted_at: Date | null;
  topic_id: string;
}

/** Claims due batches with one of these statuses, so no other worker takes them meanwhile. */
function claimBatches(
  anchoring: Anchoring,
  now: Date,
  statuses: Prisma.Sql,
): Promise<ClaimedBatch[]> {
  return anchoring.db.$queryRaw<ClaimedBatch[]>`
    UPDATE "anchor_batch"
    SET "next_attempt_at" = ${later(now, CLAIM_MS)}, "updated_at" = now()
    FROM "anchor_topic"
    WHERE "anchor_topic"."id" = "anchor_batch"."anchor_topic_id"
      AND "anchor_batch"."id" IN (
        SELECT "batch"."id"
        FROM "anchor_batch" AS "batch"
        JOIN "anchor_topic" AS "topic" ON "topic"."id" = "batch"."anchor_topic_id"
        WHERE "batch"."status"::text IN (${statuses})
          AND "batch"."next_attempt_at" <= ${now}
          AND "topic"."network" = ${anchoring.gateway.network}
          AND ${ownerFilter(anchoring.owners, Prisma.raw('"topic"."organisation_id"'))}
        ORDER BY "batch"."created_at"
        LIMIT ${CLAIM_LIMIT}
        FOR UPDATE OF "batch" SKIP LOCKED
      )
    RETURNING "anchor_batch"."id", "anchor_batch"."message", "anchor_batch"."attempts",
      "anchor_batch"."sequence_number", "anchor_batch"."submitted_at", "anchor_topic"."topic_id"`;
}

/** Step 3. Posts new batches, and batches whose last attempt failed. */
export async function submitBatches(anchoring: Anchoring, now: Date): Promise<void> {
  const { db, gateway, log } = anchoring;
  for (const batch of await claimBatches(anchoring, now, Prisma.sql`'pending', 'failed'`)) {
    const attempts = batch.attempts + 1;
    try {
      const posted = await gateway.submitMessage(batch.topic_id, batch.message);
      await db.anchorBatch.update({
        where: { id: batch.id },
        data: {
          status: 'submitted',
          attempts,
          hederaTxId: posted.transactionId,
          sequenceNumber: BigInt(posted.sequenceNumber),
          submittedAt: now,
          lastError: null,
          nextAttemptAt: later(now, confirmDelayMs(0)),
        },
      });
      log.info({ batchId: batch.id, ...posted }, 'posted an anchor batch to Hedera');
    } catch (error) {
      const code = errorCode(error);
      await db.anchorBatch.update({
        where: { id: batch.id },
        data: {
          status: 'failed',
          attempts,
          lastError: code,
          nextAttemptAt: later(now, retryDelayMs(attempts)),
        },
      });
      log.warn(
        { batchId: batch.id, attempts, error: code },
        'could not post an anchor batch to Hedera, so it will be tried again',
      );
    }
  }
}

/** Step 4. Checks posted batches against the mirror node. */
export async function confirmBatches(anchoring: Anchoring, now: Date): Promise<void> {
  const { db, gateway, mirror, log } = anchoring;
  for (const batch of await claimBatches(anchoring, now, Prisma.sql`'submitted'`)) {
    const sequenceNumber = Number(batch.sequence_number);
    try {
      const found = await mirror.getTopicMessage(batch.topic_id, sequenceNumber);
      if (!found) {
        const waited = now.getTime() - (batch.submitted_at?.getTime() ?? now.getTime());
        await db.anchorBatch.update({
          where: { id: batch.id },
          data: { nextAttemptAt: later(now, confirmDelayMs(waited)) },
        });
        continue;
      }
      const matches =
        found.text === batch.message &&
        found.topicId === batch.topic_id &&
        found.sequenceNumber === sequenceNumber &&
        found.payerAccountId === gateway.operatorAccountId;
      if (!matches) {
        // Hedera's receipt pointed to a message that isn't ours. Post the batch again.
        await db.anchorBatch.update({
          where: { id: batch.id },
          data: {
            status: 'failed',
            lastError: 'MirrorMismatch',
            nextAttemptAt: later(now, retryDelayMs(batch.attempts)),
          },
        });
        log.error(
          { batchId: batch.id, topicId: batch.topic_id, sequenceNumber },
          'the mirror node has a different message where the anchor batch should be',
        );
        continue;
      }
      await db.anchorBatch.update({
        where: { id: batch.id },
        data: {
          status: 'confirmed',
          consensusTimestamp: found.consensusTimestamp,
          confirmedAt: now,
          lastError: null,
        },
      });
      log.info(
        { batchId: batch.id, consensusTimestamp: found.consensusTimestamp },
        'confirmed an anchor batch on the mirror node',
      );
    } catch (error) {
      const code = errorCode(error);
      await db.anchorBatch.update({
        where: { id: batch.id },
        data: { lastError: code, nextAttemptAt: later(now, 30_000) },
      });
      log.warn({ batchId: batch.id, error: code }, 'could not check the mirror node');
    }
  }
}

/** Step 5. Logs an alert for each batch that's still unconfirmed after 30 minutes, once. */
export async function raiseAlerts(
  anchoring: Anchoring,
  now: Date,
): Promise<{ batches: number; unbatchedEvents: number }> {
  const { db, log } = anchoring;
  const cutoff = later(now, -ALERT_AFTER_MS);
  const stale = await db.$queryRaw<
    {
      id: string;
      status: string;
      attempts: number;
      last_error: string | null;
      organisation_id: string | null;
    }[]
  >`
    UPDATE "anchor_batch" SET "alerted_at" = ${now}, "updated_at" = now()
    FROM "anchor_topic"
    WHERE "anchor_topic"."id" = "anchor_batch"."anchor_topic_id"
      AND "anchor_batch"."status" <> 'confirmed'
      AND "anchor_batch"."alerted_at" IS NULL
      AND "anchor_batch"."created_at" < ${cutoff}
      AND ${ownerFilter(anchoring.owners, Prisma.raw('"anchor_topic"."organisation_id"'))}
    RETURNING "anchor_batch"."id", "anchor_batch"."status"::text AS "status",
      "anchor_batch"."attempts", "anchor_batch"."last_error", "anchor_topic"."organisation_id"`;
  for (const batch of stale) {
    log.error(
      {
        alert: 'anchor_batch_unconfirmed',
        batchId: batch.id,
        organisationId: batch.organisation_id,
        status: batch.status,
        attempts: batch.attempts,
        lastError: batch.last_error,
      },
      'an anchor batch is still not confirmed after 30 minutes',
    );
  }

  // Events can also be stuck before they're in a batch, for example if a topic can't be created.
  // This is logged on every run until they're batched.
  const [unbatched] = await db.$queryRaw<[{ count: number; oldest: Date | null }]>`
    SELECT count(*)::int AS "count", min("created_at") AS "oldest"
    FROM "event"
    WHERE "anchor_batch_id" IS NULL
      AND "created_at" < ${cutoff}
      AND ${ownerFilter(anchoring.owners, Prisma.raw('"organisation_id"'))}`;
  if (unbatched.count > 0) {
    log.error(
      { alert: 'events_unanchored', count: unbatched.count, oldestAt: unbatched.oldest },
      'some events are still not in an anchor batch after 30 minutes',
    );
  }
  return { batches: stale.length, unbatchedEvents: unbatched.count };
}

/** One run of the worker. A failure in one step doesn't stop the others. */
export async function runAnchoringCycle(
  anchoring: Anchoring,
  now: Date,
  options: { batch: boolean },
): Promise<void> {
  const steps: [string, () => Promise<unknown>][] = [
    ...(options.batch
      ? ([
          ['topics', () => ensureTopics(anchoring, now)],
          ['batches', () => createBatches(anchoring, now)],
        ] as [string, () => Promise<unknown>][])
      : []),
    ['submit', () => submitBatches(anchoring, now)],
    ['confirm', () => confirmBatches(anchoring, now)],
    ['alerts', () => raiseAlerts(anchoring, now)],
  ];
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (error) {
      anchoring.log.error({ step, error: errorCode(error) }, 'an anchoring step failed');
    }
  }
}

/** Starts the worker, unless Hedera isn't configured. Returns a function that stops it. */
export function startAnchoringWorker(db: Db, config: Config, log: FastifyBaseLogger): () => void {
  const gateway = hieroGateway(config);
  if (!gateway) {
    log.info('HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY are not set, so events are not anchored');
    return () => undefined;
  }
  const anchoring: Anchoring = { db, gateway, mirror: mirrorNode(config), log };
  log.info(
    { network: gateway.network, operatorAccountId: gateway.operatorAccountId },
    'anchoring events on Hedera',
  );

  let running = false;
  let lastBatchAt = 0;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    const now = new Date();
    const batch = now.getTime() - lastBatchAt >= config.ANCHOR_INTERVAL_SECONDS * 1000;
    if (batch) lastBatchAt = now.getTime();
    runAnchoringCycle(anchoring, now, { batch })
      .catch((error: unknown) => log.error({ error: errorCode(error) }, 'anchoring failed'))
      .finally(() => {
        running = false;
      });
  }, TICK_MS);

  return () => {
    clearInterval(timer);
    gateway.close();
  };
}
