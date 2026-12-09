import { createDeliverySchema } from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { actorOf, sourceOf } from '../auth/access.js';
import { recordChange } from '../changes.js';
import { requireActiveConsent } from '../consent.js';
import type { AppContext } from '../context.js';
import type { Tx } from '../db.js';
import { notFound, unprocessable } from '../errors.js';
import type { Delivery } from '../generated/prisma/client.js';
import { raiseFlags } from '../flags.js';
import { runOnce } from '../idempotency.js';
import { deliveryFlags } from '../rules.js';
import { newReceiptCode, queueReceipt } from '../sms.js';
import { COOP_READERS, COOP_STAFF, idParam, pageQuery, pastTime } from './common.js';
import { farmerScope, findFarmer } from './farmers.js';

/** Keeps the weight as a string with three decimal places, matching the database. */
const deliveryResponse = (delivery: Delivery) => ({
  ...delivery,
  weightKg: delivery.weightKg.toFixed(3),
});

/**
 * Records deliveries. Each one gets a receipt code, is checked against the yield limit and
 * macadamia closure windows, and queues an SMS receipt, all in the same transaction.
 */
export function registerDeliveryRoutes(app: FastifyInstance, { db, config }: AppContext): void {
  const readOptions = { config: { access: COOP_READERS } };

  app.post('/deliveries', { config: { access: COOP_STAFF } }, async (request, reply) => {
    const actor = actorOf(request);
    const body = createDeliverySchema.parse(request.body);

    const delivery = await db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /deliveries', () =>
        recordDelivery(tx),
      );
      return tx.delivery.findFirstOrThrow({
        where: { id: entityId, farmer: farmerScope(actor) },
      });
    });
    return reply.code(201).send(deliveryResponse(delivery));

    async function recordDelivery(tx: Tx): Promise<string> {
      const farmer = await findFarmer(tx, actor, body.farmerId);
      await requireActiveConsent(tx, farmer.id);

      const plot = await tx.plot.findFirst({
        where: { id: body.plotId, farmerId: farmer.id },
        select: { crop: true, status: true },
      });
      if (!plot) {
        throw unprocessable('wrong_plot', 'This plot does not belong to this farmer');
      }
      if (plot.status === 'rejected') {
        throw unprocessable('plot_rejected', 'This plot was rejected and cannot be used');
      }
      if (plot.crop !== body.crop) {
        throw unprocessable('wrong_crop', 'This plot is registered for a different crop');
      }

      const { id, ...fields } = body;
      const created = await tx.delivery.create({
        data: {
          id: id ?? uuidv7(),
          ...fields,
          deliveredAt: pastTime(body.deliveredAt, 'deliveredAt'),
          clerkId: actor.userId,
          receiptCode: await newReceiptCode(tx),
        },
      });
      const cooperative = await tx.organisation.findUniqueOrThrow({
        where: { id: farmer.cooperativeId },
      });
      const queued = await queueReceipt(tx, config, farmer, {
        id: created.id,
        cooperativeName: cooperative.name,
        deliveredAt: created.deliveredAt,
        crop: created.crop,
        weightKg: created.weightKg.toFixed(3),
        grade: created.grade,
        receiptCode: created.receiptCode,
      });
      if (queued) {
        await tx.delivery.update({
          where: { id: created.id },
          data: { receiptSmsStatus: 'queued' },
        });
      }
      await recordChange(tx, sourceOf(request), {
        action: 'delivery.recorded',
        entity: { type: 'delivery', id: created.id },
        organisationId: farmer.cooperativeId,
        after: {
          farmerId: created.farmerId,
          plotId: created.plotId,
          crop: created.crop,
          weightKg: created.weightKg.toFixed(3),
          grade: created.grade,
          deliveredAt: created.deliveredAt.toISOString(),
          collectionPoint: created.collectionPoint,
          clerkId: created.clerkId,
        },
      });
      const flags = await deliveryFlags(tx, {
        id: created.id,
        farmerId: farmer.id,
        crop: created.crop,
        deliveredAt: created.deliveredAt,
        county: cooperative.county,
      });
      await raiseFlags(
        tx,
        sourceOf(request),
        { type: 'delivery', id: created.id },
        farmer.cooperativeId,
        flags,
      );
      return created.id;
    }
  });

  app.get('/farmers/:id/deliveries', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const farmer = await findFarmer(db, actorOf(request), idParam(request));
    const deliveries = await db.delivery.findMany({
      where: { ...where, farmerId: farmer.id },
      ...page,
    });
    return { items: deliveries.map(deliveryResponse) };
  });

  /** The cooperative's deliveries, for the dashboard. `order=desc` lists the newest first. */
  app.get('/deliveries', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const deliveries = await db.delivery.findMany({
      where: { ...where, farmer: farmerScope(actorOf(request)) },
      ...page,
    });
    return { items: deliveries.map(deliveryResponse) };
  });

  app.get('/deliveries/:id', readOptions, async (request) => {
    const delivery = await db.delivery.findFirst({
      where: { id: idParam(request), farmer: farmerScope(actorOf(request)) },
      include: { anomalyScore: true },
    });
    if (!delivery) throw notFound();
    const { anomalyScore, ...fields } = delivery;
    return {
      ...deliveryResponse(fields),
      // Null until the anomaly model has scored it (SPEC section 7.5).
      anomalyScore: anomalyScore && {
        score: anomalyScore.score.toFixed(4),
        modelVersion: anomalyScore.modelVersion,
        reasons: anomalyScore.reasons,
        scoredAt: anomalyScore.createdAt,
      },
    };
  });
}
