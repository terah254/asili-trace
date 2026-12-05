import type { FastifyBaseLogger } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { recordChange, type ChangeSource } from './changes.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { errorCode } from './errors.js';
import { raiseFlags } from './flags.js';
import { Prisma } from './generated/prisma/client.js';
import { seasonStart } from './rules.js';
import { loadSettings } from './settings.js';

// Scores each new delivery with the ML service's anomaly model (SPEC section 7.5). A worker does
// it after the delivery is saved, so a slow or missing ML service never holds up a clerk, and a
// score never blocks anything: a high one only raises a medium flag for staff to check.

/** What the ML service gets: numbers about the delivery, never who the farmer or clerk is. */
export interface DeliveryFeatures {
  readonly weightKg: number;
  readonly weightVsFarmerMedian: number | null;
  readonly deliveryKgPerHa: number | null;
  readonly hourOfDay: number;
  readonly clerkDeliveriesToday: number;
  readonly weightVsPointMedian: number | null;
}

const reasonSchema = z.object({
  feature: z.string().min(1).max(100),
  direction: z.enum(['high', 'low', 'time']),
  value: z.number(),
  usualLow: z.number(),
  usualHigh: z.number(),
  text: z.string().min(1).max(500),
});

const resultSchema = z.object({
  score: z.number().min(0).max(1),
  modelVersion: z.string().min(1).max(200),
  reasons: z.array(reasonSchema).max(10),
});

export type AnomalyResult = z.infer<typeof resultSchema>;

export interface Scorer {
  score(features: DeliveryFeatures): Promise<AnomalyResult>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Calls the ML service's POST /anomaly/score. */
export function mlScorer(baseUrl: string, fetchImpl: Fetch = fetch): Scorer {
  const url = `${baseUrl.replace(/\/+$/, '')}/anomaly/score`;
  return {
    async score(features) {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(features),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`The ML service returned HTTP ${response.status}`);
      const parsed = resultSchema.safeParse(await response.json());
      if (!parsed.success) throw new Error('The ML service returned an unexpected answer');
      return parsed.data;
    },
  };
}

/** The farmer's median needs this many earlier deliveries, and the collection point's this many. */
const MIN_FARMER_HISTORY = 3;
const MIN_POINT_HISTORY = 5;

/**
 * The delivery's features, as they were when it was delivered: only earlier deliveries count, so
 * a score never changes because of later ones. The yield ceiling rule uses the same area and
 * season.
 */
export async function deliveryFeatures(db: Db, deliveryId: string): Promise<DeliveryFeatures> {
  const delivery = await db.delivery.findUniqueOrThrow({
    where: { id: deliveryId },
    include: { farmer: { select: { cooperativeId: true } } },
  });
  const { 'season.start': starts } = await loadSettings(db, ['season.start']);
  const start = starts[delivery.crop];
  if (!start) throw new Error(`Missing season.start for ${delivery.crop}`);
  const since = seasonStart(delivery.deliveredAt, start);

  const [row] = await db.$queryRaw<
    [
      {
        farmerMedian: number | null;
        areaHa: number | null;
        hourOfDay: number;
        clerkToday: number;
        pointMedian: number | null;
      },
    ]
  >`
    SELECT
      (SELECT CASE WHEN count(*) >= ${MIN_FARMER_HISTORY}
          THEN percentile_cont(0.5) WITHIN GROUP (ORDER BY "weight_kg") END
        FROM "delivery"
        WHERE "farmer_id" = ${delivery.farmerId}::uuid AND "crop" = ${delivery.crop}::"crop"
          AND "delivered_at" >= ${since} AND "delivered_at" < ${delivery.deliveredAt}
      )::float8 AS "farmerMedian",
      (SELECT sum("area_ha") FROM "plot"
        WHERE "farmer_id" = ${delivery.farmerId}::uuid AND "crop" = ${delivery.crop}::"crop"
          AND "status" <> 'rejected'
      )::float8 AS "areaHa",
      (extract(epoch FROM (${delivery.deliveredAt}::timestamptz AT TIME ZONE 'Africa/Nairobi')::time)
        / 3600)::float8 AS "hourOfDay",
      (SELECT count(*) FROM "delivery"
        WHERE "clerk_id" = ${delivery.clerkId}::uuid
          AND ("delivered_at" AT TIME ZONE 'Africa/Nairobi')::date
            = (${delivery.deliveredAt}::timestamptz AT TIME ZONE 'Africa/Nairobi')::date
          AND "delivered_at" < ${delivery.deliveredAt}
      )::int AS "clerkToday",
      (SELECT CASE WHEN count(*) >= ${MIN_POINT_HISTORY}
          THEN percentile_cont(0.5) WITHIN GROUP (ORDER BY "delivery"."weight_kg") END
        FROM "delivery" JOIN "farmer" ON "farmer"."id" = "delivery"."farmer_id"
        WHERE "farmer"."cooperative_id" = ${delivery.farmer.cooperativeId}::uuid
          AND "delivery"."collection_point" = ${delivery.collectionPoint}
          AND "delivery"."crop" = ${delivery.crop}::"crop"
          AND "delivery"."delivered_at" < ${delivery.deliveredAt}
          AND "delivery"."delivered_at" >= ${delivery.deliveredAt}::timestamptz - interval '30 days'
      )::float8 AS "pointMedian"`;

  const weightKg = delivery.weightKg.toNumber();
  const ratio = (base: number | null) => (base && base > 0 ? weightKg / base : null);
  return {
    weightKg,
    weightVsFarmerMedian: ratio(row.farmerMedian),
    deliveryKgPerHa: ratio(row.areaHa),
    hourOfDay: Math.min(row.hourOfDay, 23.999),
    clerkDeliveriesToday: row.clerkToday,
    weightVsPointMedian: ratio(row.pointMedian),
  };
}

const PLATFORM: ChangeSource = { userId: null, deviceId: null, requestId: null };

/**
 * Scores up to `limit` deliveries that have no score yet, oldest first. Stops early if the ML
 * service fails, and those deliveries are tried on the next run. `only` limits it to some
 * deliveries, for tests, which share one database.
 */
export async function scoreDueDeliveries(
  db: Db,
  scorer: Scorer,
  log: FastifyBaseLogger,
  options: { readonly limit?: number; readonly only?: readonly string[] } = {},
): Promise<number> {
  const limit = options.limit ?? 25;
  const filter = options.only
    ? Prisma.sql`AND "delivery"."id" = ANY(${options.only}::uuid[])`
    : Prisma.empty;
  const due = await db.$queryRaw<{ id: string }[]>`
    SELECT "delivery"."id" FROM "delivery"
    WHERE NOT EXISTS (SELECT 1 FROM "anomaly_score" WHERE "anomaly_score"."delivery_id" = "delivery"."id")
      ${filter}
    ORDER BY "delivery"."created_at", "delivery"."id"
    LIMIT ${limit}`;

  let scored = 0;
  for (const { id } of due) {
    let features: DeliveryFeatures;
    let result: AnomalyResult;
    try {
      features = await deliveryFeatures(db, id);
      result = await scorer.score(features);
    } catch (error) {
      log.warn(
        { deliveryId: id, error: errorCode(error) },
        'could not score a delivery, so scoring stops until the next run',
      );
      break;
    }
    if (await saveScore(db, id, features, result)) scored += 1;
  }
  return scored;
}

/** Saves the score, its event and any flag together. False if another worker got there first. */
async function saveScore(
  db: Db,
  deliveryId: string,
  features: DeliveryFeatures,
  result: AnomalyResult,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "anomaly_score" ("id", "delivery_id", "score", "model_version", "reasons", "features", "updated_at")
      VALUES (${uuidv7()}::uuid, ${deliveryId}::uuid, ${result.score.toFixed(4)}::numeric,
        ${result.modelVersion}, ${JSON.stringify(result.reasons)}::jsonb,
        ${JSON.stringify(features)}::jsonb, now())
      ON CONFLICT ("delivery_id") DO NOTHING
      RETURNING "id"`;
    if (inserted.length === 0) return false;

    const delivery = await tx.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
      select: { farmer: { select: { cooperativeId: true } } },
    });
    const organisationId = delivery.farmer.cooperativeId;
    const { 'anomaly.flag_threshold': threshold } = await loadSettings(tx, [
      'anomaly.flag_threshold',
    ]);
    const score = result.score.toFixed(4);
    await recordChange(tx, PLATFORM, {
      action: 'delivery.scored',
      entity: { type: 'delivery', id: deliveryId },
      organisationId,
      // Scores are decimals, so they're strings in events. Reasons are named, not repeated.
      after: {
        score,
        modelVersion: result.modelVersion,
        reasons: result.reasons.map((reason) => reason.feature),
      },
    });
    if (result.score >= threshold) {
      const why = result.reasons.map((reason) => reason.text).join(' ');
      await raiseFlags(tx, PLATFORM, { type: 'delivery', id: deliveryId }, organisationId, [
        {
          rule: 'anomaly',
          severity: 'medium',
          message: `Unusual delivery, please check. Anomaly score ${score} from model ${result.modelVersion}.${why ? ` ${why}` : ''}`,
        },
      ]);
    }
    return true;
  });
}

/** Starts the worker, unless ML_URL isn't set. Returns a function that stops it. */
export function startAnomalyWorker(db: Db, config: Config, log: FastifyBaseLogger): () => void {
  if (!config.ML_URL) {
    log.info('ML_URL is not set, so deliveries are not scored');
    return () => undefined;
  }
  const scorer = mlScorer(config.ML_URL);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    scoreDueDeliveries(db, scorer, log)
      .catch((error: unknown) => log.error({ error: errorCode(error) }, 'anomaly scoring failed'))
      .finally(() => {
        running = false;
      });
  }, config.ANOMALY_WORKER_INTERVAL_SECONDS * 1000);
  return () => clearInterval(timer);
}
