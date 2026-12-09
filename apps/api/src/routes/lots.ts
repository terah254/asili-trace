import {
  addLotInputsSchema,
  createLotSchema,
  dispatchLotSchema,
  receiveDispatchSchema,
  recordTransformationSchema,
} from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { actorOf, sourceOf, type Actor } from '../auth/access.js';
import type { AppContext } from '../context.js';
import type { Tx } from '../db.js';
import { forbidden } from '../errors.js';
import { buildLotEpcis } from '../epcis.js';
import type { Lot } from '../generated/prisma/client.js';
import { runOnce } from '../idempotency.js';
import {
  addLotInputs,
  closeLot,
  createLot,
  dispatchLot,
  findLot,
  LOT_MANAGERS,
  LOT_VIEWERS,
  lotBalance,
  lotVisibility,
  receiveDispatch,
  recordTransformation,
} from '../lots.js';
import { idParam, pageQuery } from './common.js';

/** A lot with its weights, inputs, dispatches and open flags. No personal data. */
async function lotResponse(tx: Tx, lot: Lot) {
  const balance = await lotBalance(tx, lot.id);
  const inputs = await tx.lotInput.findMany({
    where: { lotId: lot.id },
    orderBy: { id: 'asc' },
    select: { id: true, sourceDeliveryId: true, sourceLotId: true, weightKg: true },
  });
  const madeBy = await tx.transformationOutput.findUnique({
    where: { lotId: lot.id },
    select: { transformationId: true, weightKg: true },
  });
  const dispatches = await tx.dispatch.findMany({
    where: { lotId: lot.id },
    orderBy: { id: 'asc' },
  });
  const flags = await tx.flag.findMany({
    where: { entityType: 'lot', entityId: lot.id },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      rule: true,
      severity: true,
      message: true,
      status: true,
      explanation: true,
    },
  });
  return {
    ...lot,
    producedKg: balance.producedKg.toFixed(3),
    availableKg: balance.availableKg.toFixed(3),
    inputs: inputs.map((input) => ({ ...input, weightKg: input.weightKg.toFixed(3) })),
    madeBy: madeBy && { ...madeBy, weightKg: madeBy.weightKg.toFixed(3) },
    dispatches: dispatches.map((dispatch) => ({
      ...dispatch,
      dispatchedWeightKg: dispatch.dispatchedWeightKg.toFixed(3),
      receivedWeightKg: dispatch.receivedWeightKg?.toFixed(3) ?? null,
    })),
    flags,
  };
}

/** Dispatches sent from, or to, the user's organisation. */
function dispatchScope(actor: Actor) {
  if (actor.role === 'admin') return {};
  if (!actor.organisationId) throw forbidden();
  return {
    OR: [{ fromOrganisationId: actor.organisationId }, { toOrganisationId: actor.organisationId }],
  };
}

export function registerLotRoutes(app: FastifyInstance, { db }: AppContext): void {
  const readOptions = { config: { access: LOT_VIEWERS } };
  const writeOptions = { config: { access: LOT_MANAGERS } };

  app.post('/lots', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const body = createLotSchema.parse(request.body);
    const response = await db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /lots', async () => {
        return (await createLot(tx, actor, sourceOf(request), body)).id;
      });
      return lotResponse(tx, await findLot(tx, actor, entityId));
    });
    return reply.code(201).send(response);
  });

  app.get('/lots', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const lots = await db.lot.findMany({
      where: { AND: [where, lotVisibility(actorOf(request))] },
      ...page,
    });
    const items = [];
    for (const lot of lots) {
      const { producedKg, availableKg } = await lotBalance(db, lot.id);
      items.push({
        ...lot,
        producedKg: producedKg.toFixed(3),
        availableKg: availableKg.toFixed(3),
      });
    }
    return { items };
  });

  app.get('/lots/:id', readOptions, async (request) =>
    lotResponse(db, await findLot(db, actorOf(request), idParam(request))),
  );

  app.post('/lots/:id/inputs', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const { inputs } = addLotInputsSchema.parse(request.body);
    return db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /lots/:id/inputs', async () => {
        const id = idParam(request);
        await addLotInputs(tx, actor, sourceOf(request), id, inputs);
        return id;
      });
      return lotResponse(tx, await findLot(tx, actor, entityId));
    });
  });

  app.post('/lots/:id/close', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    return db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /lots/:id/close', async () => {
        return (await closeLot(tx, actor, sourceOf(request), idParam(request))).id;
      });
      return lotResponse(tx, await findLot(tx, actor, entityId));
    });
  });

  app.post('/transformations', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const body = recordTransformationSchema.parse(request.body);
    const response = await db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /transformations', async () => {
        return (await recordTransformation(tx, actor, sourceOf(request), body)).id;
      });
      const transformation = await tx.transformation.findUniqueOrThrow({
        where: { id: entityId },
        include: { inputs: true, outputs: true },
      });
      const outputs = [];
      for (const output of transformation.outputs) {
        outputs.push(await lotResponse(tx, await findLot(tx, actor, output.lotId)));
      }
      return {
        id: transformation.id,
        crop: transformation.crop,
        process: transformation.process,
        performedAt: transformation.performedAt,
        inputs: transformation.inputs.map(({ lotId, weightKg }) => ({
          lotId,
          weightKg: weightKg.toFixed(3),
        })),
        outputs,
      };
    });
    return reply.code(201).send(response);
  });

  app.post('/lots/:id/dispatch', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const body = dispatchLotSchema.parse(request.body);
    const response = await db.$transaction(async (tx) => {
      const { entityId } = await runOnce(
        tx,
        request,
        reply,
        'POST /lots/:id/dispatch',
        async () => {
          return (await dispatchLot(tx, actor, sourceOf(request), idParam(request), body)).id;
        },
      );
      const dispatch = await tx.dispatch.findUniqueOrThrow({ where: { id: entityId } });
      return lotResponse(tx, await findLot(tx, actor, dispatch.lotId));
    });
    return reply.code(201).send(response);
  });

  /** Dispatches to and from the user's organisation, newest first, for receiving. */
  app.get('/dispatches', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const dispatches = await db.dispatch.findMany({
      where: { AND: [where, dispatchScope(actorOf(request))] },
      ...page,
      include: { lot: { select: { code: true, crop: true, productForm: true } } },
    });
    return {
      items: dispatches.map((dispatch) => ({
        ...dispatch,
        dispatchedWeightKg: dispatch.dispatchedWeightKg.toFixed(3),
        receivedWeightKg: dispatch.receivedWeightKg?.toFixed(3) ?? null,
      })),
    };
  });

  app.post('/dispatches/:id/receive', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const body = receiveDispatchSchema.parse(request.body);
    return db.$transaction(async (tx) => {
      const operation = 'POST /dispatches/:id/receive';
      const { entityId } = await runOnce(tx, request, reply, operation, async () => {
        return (await receiveDispatch(tx, actor, sourceOf(request), idParam(request), body)).id;
      });
      const dispatch = await tx.dispatch.findUniqueOrThrow({ where: { id: entityId } });
      return lotResponse(tx, await findLot(tx, actor, dispatch.lotId));
    });
  });

  /** The lot's whole history as an EPCIS 2.0 document (SPEC section 7.1). */
  app.get('/lots/:id/epcis', readOptions, async (request, reply) => {
    const lot = await findLot(db, actorOf(request), idParam(request));
    const document = await buildLotEpcis(db, lot.id);
    return reply.type('application/ld+json').send(document);
  });
}
