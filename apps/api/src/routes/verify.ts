import type {
  OriginStep,
  OriginSummary,
  ProofStep,
  VerifiableEvent,
  VerifiableLot,
} from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/access.js';
import type { AppContext } from '../context.js';
import type { Db } from '../db.js';
import { lotGenealogy } from '../epcis.js';
import { notFound } from '../errors.js';
import { countPageView } from '../metrics.js';
import type { Prisma } from '../generated/prisma/client.js';
import { idParam } from './common.js';

// Public verification (SPEC section 7.3). These endpoints need no account. They return event
// payloads, which have no readable personal data (SPEC section 6), with their Merkle proofs and
// where each batch was anchored. The browser checks all of it against Hedera itself.

const withAnchor = {
  anchorBatch: { include: { topic: true } },
  proof: true,
} as const satisfies Prisma.EventInclude;

type AnchoredEvent = Prisma.EventGetPayload<{ include: typeof withAnchor }>;

function verifiable(event: AnchoredEvent): VerifiableEvent {
  const batch = event.anchorBatch;
  return {
    event: {
      id: event.id,
      type: event.type,
      at: event.createdAt.toISOString(),
      hash: event.eventHash,
      payload: event.canonicalPayload,
    },
    anchor:
      batch && event.proof
        ? {
            status: batch.status,
            batchId: batch.id,
            root: batch.merkleRoot,
            eventCount: batch.eventCount,
            from: batch.firstEventAt.toISOString(),
            to: batch.lastEventAt.toISOString(),
            network: batch.topic.network,
            topicId: batch.topic.topicId,
            sequenceNumber: batch.sequenceNumber === null ? null : Number(batch.sequenceNumber),
            transactionId: batch.hederaTxId,
            consensusTimestamp: batch.consensusTimestamp,
            leafIndex: event.proof.leafIndex,
            proof: event.proof.proof as unknown as ProofStep[],
          }
        : null,
  };
}

const lotParamSchema = z.object({
  lot: z.union([z.uuid(), z.string().regex(/^L-[0-9A-Z]{8}$/i)]),
});

/** A lot by its ID or its printed code, such as L-7K3M9Q2X. */
async function findPublicLot(db: Db, request: FastifyRequest) {
  const { lot } = lotParamSchema.parse(request.params);
  const found = z.uuid().safeParse(lot).success
    ? await db.lot.findUnique({ where: { id: lot } })
    : await db.lot.findUnique({ where: { code: lot.toUpperCase() } });
  if (!found) throw notFound();
  return found;
}

/** The events that make up a lot's history (SPEC section 7.3), oldest first. */
async function lotHistory(db: Db, lotId: string) {
  const { lots, deliveries, transformations, dispatches } = await lotGenealogy(db, lotId);
  const lotIds = [...lots];
  // Deforestation risk checks of the plots the lot came from (SPEC section 7.6).
  const checks = await db.complianceCheck.findMany({
    where: { plot: { deliveries: { some: { id: { in: [...deliveries] } } } } },
    select: { id: true },
  });
  const events = await db.event.findMany({
    where: {
      OR: [
        { type: 'delivery.recorded', entityId: { in: [...deliveries] } },
        {
          type: { in: ['lot.created', 'lot.inputs_added', 'lot.closed'] },
          entityId: { in: lotIds },
        },
        { type: 'transformation.recorded', entityId: { in: [...transformations] } },
        { type: { in: ['dispatch.sent', 'dispatch.received'] }, entityId: { in: dispatches } },
        {
          type: 'compliance_check.recorded',
          entityId: { in: checks.map(({ id }) => id) },
        },
      ],
    },
    include: withAnchor,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return { lotIds, deliveryIds: [...deliveries], transformations, dispatches, events };
}

const kenyaDate = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(date);

export function registerVerifyRoutes(app: FastifyInstance, { config, db }: AppContext): void {
  app.get(
    '/verify/:id',
    { config: { access: 'public' } },
    async (request): Promise<VerifiableEvent> => {
      const event = await db.event.findUnique({
        where: { id: idParam(request) },
        include: withAnchor,
      });
      if (!event) throw notFound();
      await countPageView(db, 'verify_event');
      return verifiable(event);
    },
  );

  app.get(
    '/verify/lot/:lot',
    { config: { access: 'public' } },
    async (request): Promise<VerifiableLot> => {
      const lot = await findPublicLot(db, request);
      const { events } = await lotHistory(db, lot.id);
      await countPageView(db, 'verify_lot');
      return {
        lot: { id: lot.id, code: lot.code, crop: lot.crop, productForm: lot.productForm },
        events: events.map(verifiable),
      };
    },
  );

  // The QR origin page (SPEC section 7.11): region, cooperative, harvest period and process
  // steps. Nothing about farmers, plots or weights.
  app.get(
    '/origin/:lot',
    { config: { access: 'public' } },
    async (request): Promise<OriginSummary> => {
      const lot = await findPublicLot(db, request);
      const history = await lotHistory(db, lot.id);
      await countPageView(db, 'origin');
      const [deliveries, transformations, dispatches] = await Promise.all([
        db.delivery.findMany({
          where: { id: { in: history.deliveryIds } },
          select: { deliveredAt: true, farmer: { select: { cooperative: true } } },
        }),
        db.transformation.findMany({
          where: { id: { in: [...history.transformations] } },
          include: { organisation: true },
          orderBy: { performedAt: 'asc' },
        }),
        db.dispatch.findMany({
          where: { id: { in: history.dispatches } },
          include: { fromOrganisation: true, toOrganisation: true },
          orderBy: { dispatchedAt: 'asc' },
        }),
      ]);

      const cooperatives = new Map(
        deliveries.map(({ farmer }) => [farmer.cooperative.id, farmer.cooperative]),
      );
      const times = deliveries.map((delivery) => delivery.deliveredAt.getTime());
      // Processing, dispatch and receipt. Making a lot is bookkeeping, so it is not a step here.
      const steps: (Omit<OriginStep, 'at'> & { at: Date })[] = [
        ...transformations.map((step) => ({
          at: step.performedAt,
          step: 'processed' as const,
          organisation: step.organisation.name,
          process: step.process,
        })),
        ...dispatches.flatMap((step) => [
          {
            at: step.dispatchedAt,
            step: 'dispatched' as const,
            organisation: step.fromOrganisation.name,
            to: step.toOrganisation.name,
          },
          ...(step.receivedAt
            ? [
                {
                  at: step.receivedAt,
                  step: 'received' as const,
                  organisation: step.toOrganisation.name,
                },
              ]
            : []),
        ]),
      ].sort((a, b) => a.at.getTime() - b.at.getTime());

      return {
        lot: { id: lot.id, code: lot.code, crop: lot.crop, productForm: lot.productForm },
        region: {
          counties: [...new Set([...cooperatives.values()].map((coop) => coop.county))].sort(),
          cooperatives: [...cooperatives.values()].map((coop) => coop.name).sort(),
        },
        harvest:
          times.length > 0
            ? {
                from: kenyaDate(new Date(Math.min(...times))),
                to: kenyaDate(new Date(Math.max(...times))),
              }
            : null,
        steps: steps.map(({ at, ...step }) => ({ ...step, at: at.toISOString() })),
        anchoring: {
          network: config.HEDERA_NETWORK,
          events: history.events.length,
          confirmed: history.events.filter((event) => event.anchorBatch?.status === 'confirmed')
            .length,
        },
      };
    },
  );

  // For the dashboard banner (SPEC section 7.2). Admins see everything, others their organisation.
  app.get(
    '/anchoring/status',
    { config: { access: ['admin', 'coop_manager', 'processor', 'exporter'] } },
    async (request) => {
      const actor = actorOf(request);
      const own = actor.role === 'admin' ? {} : { organisationId: actor.organisationId };
      const ownTopic =
        actor.role === 'admin' ? {} : { topic: { organisationId: actor.organisationId } };
      const alertBefore = new Date(Date.now() - 30 * 60_000);
      const [unanchored, oldest, counts, stale] = await Promise.all([
        db.event.count({ where: { ...own, anchorBatchId: null } }),
        db.event.findFirst({
          where: { ...own, anchorBatchId: null },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
        db.anchorBatch.groupBy({
          by: ['status'],
          where: ownTopic,
          _count: { _all: true },
        }),
        db.anchorBatch.findMany({
          where: {
            ...ownTopic,
            status: { not: 'confirmed' },
            OR: [{ alertedAt: { not: null } }, { createdAt: { lt: alertBefore } }],
          },
          orderBy: { createdAt: 'asc' },
          take: 20,
        }),
      ]);
      return {
        enabled: config.HEDERA_OPERATOR_ID !== undefined,
        network: config.HEDERA_NETWORK,
        unanchoredEvents: { count: unanchored, oldestAt: oldest?.createdAt.toISOString() ?? null },
        batches: Object.fromEntries(
          ['pending', 'submitted', 'failed', 'confirmed'].map((status) => [
            status,
            counts.find((count) => count.status === status)?._count._all ?? 0,
          ]),
        ),
        // Batches still unconfirmed after 30 minutes. The dashboard shows a banner for these.
        alerts: stale.map((batch) => ({
          batchId: batch.id,
          status: batch.status,
          attempts: batch.attempts,
          lastError: batch.lastError,
          createdAt: batch.createdAt.toISOString(),
        })),
      };
    },
  );
}
