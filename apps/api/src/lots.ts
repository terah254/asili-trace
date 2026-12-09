import { randomInt } from 'node:crypto';
import {
  cropForms,
  type Crop,
  type CreateLotInput,
  type ProductForm,
  type RecordTransformationInput,
  type UserRole,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Actor } from './auth/access.js';
import { recordChange, type ChangeSource } from './changes.js';
import type { Tx } from './db.js';
import { ApiError, forbidden, notFound, unprocessable } from './errors.js';
import { lotGenealogy } from './epcis.js';
import { blockingFlags, raiseFlags, type FlagInput } from './flags.js';
import { Prisma, type Lot } from './generated/prisma/client.js';
import { pastTime } from './routes/common.js';
import { loadSettings } from './settings.js';

const Decimal = Prisma.Decimal;
type Decimal = Prisma.Decimal;

/** Managers of cooperatives, processors and exporters run lots for their own organisation. */
export const LOT_MANAGERS = [
  'coop_manager',
  'processor',
  'exporter',
] as const satisfies readonly UserRole[];
/** Admins can read every lot, but can't change any. */
export const LOT_READERS = [...LOT_MANAGERS, 'admin'] as const satisfies readonly UserRole[];
/**
 * Lot readers, plus auditors, who can read the lots shared with their organisation (SPEC
 * section 3): ones it made, holds or was sent. Auditors can't see flags or settings.
 */
export const LOT_VIEWERS = [...LOT_READERS, 'auditor'] as const satisfies readonly UserRole[];

/** The form a crop is delivered in by farmers. */
export const deliveredForm = (crop: Crop): ProductForm => cropForms[crop][0];

function organisationOf(actor: Actor): string {
  if (!actor.organisationId) throw forbidden();
  return actor.organisationId;
}

/**
 * Lots a user can see: those their organisation made or holds, and those dispatched to it.
 * Admins see all of them.
 */
export function lotVisibility(actor: Actor): Prisma.LotWhereInput {
  if (actor.role === 'admin') return {};
  const org = organisationOf(actor);
  return {
    OR: [
      { organisationId: org },
      { holderOrganisationId: org },
      { dispatches: { some: { toOrganisationId: org } } },
    ],
  };
}

/** A lot the user can see. Otherwise, the same error as a missing one. */
export async function findLot(tx: Tx, actor: Actor, id: string): Promise<Lot> {
  const lot = await tx.lot.findFirst({ where: { ...lotVisibility(actor), id } });
  if (!lot) throw notFound();
  return lot;
}

/** A lot the user's organisation holds now, so it can change it. */
export async function heldLot(tx: Tx, actor: Actor, id: string): Promise<Lot> {
  const lot = await findLot(tx, actor, id);
  if (lot.holderOrganisationId !== organisationOf(actor)) throw forbidden();
  return lot;
}

/**
 * Locks lots until the transaction ends, always in ID order so two requests can't deadlock.
 * Weight checks read balances after this, so simultaneous requests can't both use the same weight.
 */
async function lockLots(tx: Tx, ids: readonly string[]): Promise<void> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "lot" WHERE "id" IN (${Prisma.join(sorted.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY "id" FOR UPDATE`;
}

export interface LotBalance {
  /** Weight from the lot's inputs, or from the transformation that made it. */
  producedKg: Decimal;
  /** What the holder can use: the produced weight, or the weight received after a dispatch. */
  startKg: Decimal;
  /** Weight taken out since then, by other lots and transformations. */
  usedKg: Decimal;
  availableKg: Decimal;
}

export async function lotBalance(tx: Tx, lotId: string): Promise<LotBalance> {
  const [row] = await tx.$queryRaw<
    [{ produced: string; received: string | null; receivedAt: Date | null }]
  >`
    SELECT
      ((SELECT coalesce(sum("weight_kg"), 0) FROM "lot_input" WHERE "lot_id" = ${lotId}::uuid)
        + (SELECT coalesce(sum("weight_kg"), 0) FROM "transformation_output"
            WHERE "lot_id" = ${lotId}::uuid))::text AS "produced",
      latest."received_weight_kg"::text AS "received",
      latest."received_at" AS "receivedAt"
    FROM (SELECT 1) AS one
    LEFT JOIN LATERAL (
      SELECT "received_weight_kg", "received_at" FROM "dispatch"
      WHERE "lot_id" = ${lotId}::uuid AND "received_at" IS NOT NULL
      ORDER BY "received_at" DESC LIMIT 1
    ) AS latest ON TRUE`;
  // Only use after the latest receipt counts against the received weight.
  const since = row.receivedAt ?? new Date(0);
  const [used] = await tx.$queryRaw<[{ used: string }]>`
    SELECT (
      (SELECT coalesce(sum("weight_kg"), 0) FROM "lot_input"
        WHERE "source_lot_id" = ${lotId}::uuid AND "created_at" >= ${since})
      + (SELECT coalesce(sum(ti."weight_kg"), 0) FROM "transformation_input" ti
          WHERE ti."lot_id" = ${lotId}::uuid AND ti."created_at" >= ${since})
    )::text AS "used"`;
  const producedKg = new Decimal(row.produced);
  const startKg = row.received === null ? producedKg : new Decimal(row.received);
  const usedKg = new Decimal(used.used);
  return { producedKg, startKg, usedKg, availableKg: startKg.minus(usedKg) };
}

/** Lot details recorded in events and the audit log. They contain no personal data. */
function lotState(lot: Lot) {
  return {
    code: lot.code,
    crop: lot.crop,
    productForm: lot.productForm,
    status: lot.status,
    organisationId: lot.organisationId,
    holderOrganisationId: lot.holderOrganisationId,
  };
}

const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** For example L-7K3M9Q2X. Short enough to read out or print on a bag label. */
function newLotCode(): string {
  return `L-${Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(32)]).join('')}`;
}

async function insertLot(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  input: { id?: string | undefined; crop: Crop; productForm: ProductForm },
): Promise<Lot> {
  const org = organisationOf(actor);
  const lot = await tx.lot.create({
    data: {
      id: input.id ?? uuidv7(),
      code: newLotCode(),
      organisationId: org,
      holderOrganisationId: org,
      crop: input.crop,
      productForm: input.productForm,
      createdById: actor.userId,
    },
  });
  await recordChange(tx, source, {
    action: 'lot.created',
    entity: { type: 'lot', id: lot.id },
    organisationId: org,
    after: lotState(lot),
  });
  return lot;
}

export function createLot(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  input: CreateLotInput,
): Promise<Lot> {
  return insertLot(tx, actor, source, input);
}

/** A flag when a lot has given out more than it had, within the tolerance. */
async function overdrawFlag(tx: Tx, lot: Lot, tolerance: number): Promise<FlagInput | null> {
  const balance = await lotBalance(tx, lot.id);
  const limit = balance.startKg.times(1 + tolerance);
  if (balance.usedKg.lte(limit)) return null;
  return {
    rule: 'mass_balance',
    severity: 'high',
    message: `Uses more of lot ${lot.code} than it has: ${balance.usedKg.toFixed(3)} kg of ${balance.startKg.toFixed(3)} kg`,
  };
}

export async function addLotInputs(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  lotId: string,
  inputs: readonly ({ deliveryId: string } | { lotId: string; weightKg: string })[],
): Promise<void> {
  const lot = await heldLot(tx, actor, lotId);
  const sourceLotIds = inputs.flatMap((input) => ('lotId' in input ? [input.lotId] : []));
  await lockLots(tx, [lot.id, ...sourceLotIds]);
  const current = await tx.lot.findUniqueOrThrow({ where: { id: lot.id } });
  if (current.status !== 'open') {
    throw new ApiError(409, 'lot_not_open', 'Only an open lot can take more inputs');
  }
  if (current.productForm === 'kernel') {
    await requireMaturityCleared(tx, {
      lotIds: sourceLotIds,
      deliveryIds: inputs.flatMap((input) => ('deliveryId' in input ? [input.deliveryId] : [])),
    });
  }

  const { 'mass_balance.tolerance': tolerance } = await loadSettings(tx, [
    'mass_balance.tolerance',
  ]);
  const added: { deliveryId?: string; lotId?: string; weightKg: string }[] = [];
  const flags: FlagInput[] = [];

  for (const input of inputs) {
    if ('deliveryId' in input) {
      // Only the cooperative's own deliveries, which haven't gone into another lot.
      const delivery = await tx.delivery.findFirst({
        where: { id: input.deliveryId, farmer: { cooperativeId: current.holderOrganisationId } },
        include: { lotInput: { select: { id: true } } },
      });
      if (!delivery) throw unprocessable('unknown_delivery', 'A delivery was not found');
      if (delivery.lotInput) {
        throw new ApiError(409, 'delivery_in_lot', 'A delivery is already in a lot');
      }
      if (delivery.crop !== current.crop || deliveredForm(delivery.crop) !== current.productForm) {
        throw unprocessable('wrong_crop', 'A delivery is a different crop or form from the lot');
      }
      const weightKg = delivery.weightKg.toFixed(3);
      await tx.lotInput.create({
        data: {
          id: uuidv7(),
          lotId: current.id,
          sourceDeliveryId: delivery.id,
          weightKg,
          createdById: actor.userId,
        },
      });
      added.push({ deliveryId: delivery.id, weightKg });
    } else {
      const from = await tx.lot.findFirst({
        where: { id: input.lotId, holderOrganisationId: current.holderOrganisationId },
      });
      if (!from || from.id === current.id) {
        throw unprocessable('unknown_lot', 'A source lot was not found');
      }
      if (from.status !== 'closed' && from.status !== 'received') {
        throw unprocessable('source_not_ready', 'Only closed or received lots can be used');
      }
      if (from.crop !== current.crop || from.productForm !== current.productForm) {
        throw unprocessable('wrong_crop', 'A source lot is a different crop or form');
      }
      const weightKg = new Decimal(input.weightKg).toFixed(3);
      await tx.lotInput.create({
        data: {
          id: uuidv7(),
          lotId: current.id,
          sourceLotId: from.id,
          weightKg,
          createdById: actor.userId,
        },
      });
      added.push({ lotId: from.id, weightKg });
      const flag = await overdrawFlag(tx, from, tolerance);
      if (flag) flags.push(flag);
    }
  }

  await recordChange(tx, source, {
    action: 'lot.inputs_added',
    entity: { type: 'lot', id: current.id },
    organisationId: current.holderOrganisationId,
    after: { lot: lotState(current), inputs: added },
  });
  await raiseFlags(
    tx,
    source,
    { type: 'lot', id: current.id },
    current.holderOrganisationId,
    flags,
  );
}

/**
 * Refuses to put anything into a kernel lot while something in its history failed a maturity test
 * that nobody has explained or resolved (SPEC section 7.4, rule 7). Explaining or resolving the
 * flag needs a written reason, so it's the manager's override.
 */
export async function requireMaturityCleared(
  tx: Tx,
  sources: { readonly lotIds: readonly string[]; readonly deliveryIds: readonly string[] },
): Promise<void> {
  const lots = new Set<string>();
  const deliveries = new Set(sources.deliveryIds);
  for (const lotId of sources.lotIds) {
    const history = await lotGenealogy(tx, lotId);
    for (const id of history.lots) lots.add(id);
    for (const id of history.deliveries) deliveries.add(id);
  }
  const open = await tx.flag.findFirst({
    where: {
      rule: 'maturity_failed',
      status: 'open',
      OR: [
        { entityType: 'lot', entityId: { in: [...lots] } },
        { entityType: 'delivery', entityId: { in: [...deliveries] } },
      ],
    },
    select: { id: true },
  });
  if (open) {
    throw new ApiError(
      409,
      'maturity_not_cleared',
      'Something in this lot’s history failed a maturity test. A manager must explain or resolve that flag before it can go into a kernel lot',
    );
  }
}

/** Refuses the action while the lot has a high flag that nobody has explained or resolved. */
async function requireNoBlockingFlags(tx: Tx, lot: Lot, action: string): Promise<void> {
  const blocking = await blockingFlags(tx, { type: 'lot', id: lot.id });
  if (blocking.length > 0) {
    throw new ApiError(
      409,
      'lot_blocked',
      `This lot can't be ${action} until a manager explains or resolves its high flags`,
    );
  }
}

export async function closeLot(tx: Tx, actor: Actor, source: ChangeSource, lotId: string) {
  const lot = await heldLot(tx, actor, lotId);
  await lockLots(tx, [lot.id]);
  const current = await tx.lot.findUniqueOrThrow({ where: { id: lot.id } });
  if (current.status !== 'open') throw new ApiError(409, 'lot_not_open', 'This lot is not open');
  await requireNoBlockingFlags(tx, current, 'closed');
  const { producedKg } = await lotBalance(tx, current.id);
  if (producedKg.lte(0)) throw unprocessable('lot_empty', 'An empty lot cannot be closed');

  const closed = await tx.lot.update({
    where: { id: current.id },
    data: { status: 'closed', closedAt: new Date() },
  });
  await recordChange(tx, source, {
    action: 'lot.closed',
    entity: { type: 'lot', id: closed.id },
    organisationId: closed.holderOrganisationId,
    before: lotState(current),
    after: { ...lotState(closed), weightKg: producedKg.toFixed(3) },
  });
  return closed;
}

/**
 * Records processing that turns input lots into new output lots. If the outputs weigh more than
 * the inputs allow (SPEC section 7.4, rule 1), every output lot gets a high flag.
 */
export async function recordTransformation(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  input: RecordTransformationInput,
): Promise<{ id: string; outputLotIds: string[] }> {
  const org = organisationOf(actor);
  const inputIds = input.inputs.map(({ lotId }) => lotId);
  if (new Set(inputIds).size !== inputIds.length) {
    throw unprocessable('duplicate_input', 'Each input lot can only be listed once');
  }
  await lockLots(tx, inputIds);
  const lots = await tx.lot.findMany({
    where: { id: { in: inputIds }, holderOrganisationId: org },
  });
  if (lots.length !== inputIds.length)
    throw unprocessable('unknown_lot', 'An input lot was not found');
  const crop = lots[0]?.crop;
  if (!crop || lots.some((lot) => lot.crop !== crop)) {
    throw unprocessable('wrong_crop', 'All input lots must be the same crop');
  }
  if (lots.some((lot) => lot.status !== 'closed' && lot.status !== 'received')) {
    throw unprocessable('source_not_ready', 'Only closed or received lots can be processed');
  }
  for (const output of input.outputs) {
    if (!(cropForms[crop] as readonly string[]).includes(output.productForm)) {
      throw unprocessable('wrong_form', 'An output form is not possible for this crop');
    }
  }

  if (input.outputs.some((output) => output.productForm === 'kernel')) {
    await requireMaturityCleared(tx, { lotIds: inputIds, deliveryIds: [] });
  }

  const settings = await loadSettings(tx, ['mass_balance.max_ratio', 'mass_balance.tolerance']);
  const ratio = settings['mass_balance.max_ratio'][crop]?.[input.process];
  if (ratio === undefined) {
    throw unprocessable('process_not_allowed', 'This process is not set up for this crop');
  }
  const tolerance = settings['mass_balance.tolerance'];
  const performedAt = pastTime(input.performedAt, 'performedAt');

  const transformation = await tx.transformation.create({
    data: {
      id: input.id ?? uuidv7(),
      organisationId: org,
      crop,
      process: input.process,
      performedAt,
      createdById: actor.userId,
    },
  });
  for (const item of input.inputs) {
    await tx.transformationInput.create({
      data: {
        id: uuidv7(),
        transformationId: transformation.id,
        lotId: item.lotId,
        weightKg: new Decimal(item.weightKg).toFixed(3),
      },
    });
  }
  const outputs: { lot: Lot; weightKg: string }[] = [];
  for (const item of input.outputs) {
    const lot = await insertLot(tx, actor, source, {
      id: item.id,
      crop,
      productForm: item.productForm,
    });
    const weightKg = new Decimal(item.weightKg).toFixed(3);
    await tx.transformationOutput.create({
      data: { id: uuidv7(), transformationId: transformation.id, lotId: lot.id, weightKg },
    });
    outputs.push({ lot, weightKg });
  }

  const inKg = input.inputs.reduce((sum, { weightKg }) => sum.plus(weightKg), new Decimal(0));
  const outKg = input.outputs.reduce((sum, { weightKg }) => sum.plus(weightKg), new Decimal(0));
  const flags: FlagInput[] = [];
  const allowedKg = inKg.times(ratio).times(1 + tolerance);
  if (outKg.gt(allowedKg)) {
    flags.push({
      rule: 'mass_balance',
      severity: 'high',
      message: `Output of ${outKg.toFixed(3)} kg is more than ${allowedKg.toFixed(3)} kg allowed from ${inKg.toFixed(3)} kg of input (${input.process}, ratio ${ratio}, tolerance ${tolerance})`,
    });
  }
  for (const lot of lots) {
    const flag = await overdrawFlag(tx, lot, tolerance);
    if (flag) flags.push(flag);
  }

  await recordChange(tx, source, {
    action: 'transformation.recorded',
    entity: { type: 'transformation', id: transformation.id },
    organisationId: org,
    after: {
      crop,
      process: input.process,
      performedAt: performedAt.toISOString(),
      inputs: input.inputs.map(({ lotId, weightKg }) => ({
        lotId,
        weightKg: new Decimal(weightKg).toFixed(3),
      })),
      outputs: outputs.map(({ lot, weightKg }) => ({
        lotId: lot.id,
        productForm: lot.productForm,
        weightKg,
      })),
    },
  });
  for (const { lot } of outputs) {
    await raiseFlags(tx, source, { type: 'lot', id: lot.id }, org, flags);
  }
  return { id: transformation.id, outputLotIds: outputs.map(({ lot }) => lot.id) };
}

/** Sends a whole lot to another organisation. */
export async function dispatchLot(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  lotId: string,
  input: { toOrganisationId: string; dispatchedAt: string },
) {
  const lot = await heldLot(tx, actor, lotId);
  await lockLots(tx, [lot.id]);
  const current = await tx.lot.findUniqueOrThrow({ where: { id: lot.id } });
  if (current.status !== 'closed' && current.status !== 'received') {
    throw new ApiError(409, 'lot_not_ready', 'Only a closed or received lot can be dispatched');
  }
  await requireNoBlockingFlags(tx, current, 'dispatched');
  if (input.toOrganisationId === current.holderOrganisationId) {
    throw unprocessable('same_organisation', 'A lot cannot be dispatched to its own holder');
  }
  const destination = await tx.organisation.findUnique({ where: { id: input.toOrganisationId } });
  if (!destination) throw unprocessable('unknown_organisation', 'The destination was not found');
  const { availableKg } = await lotBalance(tx, current.id);
  if (availableKg.lte(0)) throw unprocessable('lot_empty', 'This lot has nothing left to dispatch');

  const dispatchedAt = pastTime(input.dispatchedAt, 'dispatchedAt');
  const dispatch = await tx.dispatch.create({
    data: {
      id: uuidv7(),
      lotId: current.id,
      fromOrganisationId: current.holderOrganisationId,
      toOrganisationId: destination.id,
      dispatchedWeightKg: availableKg.toFixed(3),
      dispatchedAt,
      sentById: actor.userId,
    },
  });
  const dispatched = await tx.lot.update({
    where: { id: current.id },
    data: { status: 'dispatched' },
  });
  await recordChange(tx, source, {
    action: 'dispatch.sent',
    entity: { type: 'dispatch', id: dispatch.id },
    organisationId: current.holderOrganisationId,
    after: {
      lotId: current.id,
      fromOrganisationId: dispatch.fromOrganisationId,
      toOrganisationId: dispatch.toOrganisationId,
      dispatchedWeightKg: dispatch.dispatchedWeightKg.toFixed(3),
      dispatchedAt: dispatchedAt.toISOString(),
      lot: lotState(dispatched),
    },
  });
  return dispatch;
}

/**
 * Receives a dispatched lot. The received weight can't be more than the dispatched weight plus
 * the tolerance (SPEC section 7.4, rule 2). The lot then belongs to the receiver.
 */
export async function receiveDispatch(
  tx: Tx,
  actor: Actor,
  source: ChangeSource,
  dispatchId: string,
  input: { receivedWeightKg: string; receivedAt: string },
) {
  const org = organisationOf(actor);
  const dispatch = await tx.dispatch.findFirst({
    where: { id: dispatchId, toOrganisationId: org },
  });
  if (!dispatch) throw notFound();
  await lockLots(tx, [dispatch.lotId]);
  const current = await tx.dispatch.findUniqueOrThrow({ where: { id: dispatch.id } });
  if (current.receivedAt) {
    throw new ApiError(409, 'already_received', 'This dispatch has already been received');
  }

  const { 'dispatch.received_tolerance': tolerance } = await loadSettings(tx, [
    'dispatch.received_tolerance',
  ]);
  const received = new Decimal(input.receivedWeightKg);
  const limit = current.dispatchedWeightKg.times(1 + tolerance);
  if (received.gt(limit)) {
    throw unprocessable(
      'received_weight_too_high',
      `The received weight is more than the dispatched ${current.dispatchedWeightKg.toFixed(3)} kg allows`,
    );
  }
  const receivedAt = pastTime(input.receivedAt, 'receivedAt');
  if (receivedAt < current.dispatchedAt) {
    throw unprocessable('received_before_dispatch', 'A lot cannot be received before it was sent');
  }

  const updated = await tx.dispatch.update({
    where: { id: current.id },
    data: { receivedAt, receivedWeightKg: received.toFixed(3), receivedById: actor.userId },
  });
  const lot = await tx.lot.update({
    where: { id: current.lotId },
    data: { status: 'received', holderOrganisationId: org },
  });
  await recordChange(tx, source, {
    action: 'dispatch.received',
    entity: { type: 'dispatch', id: current.id },
    organisationId: org,
    before: { lotId: current.lotId, receivedAt: null, receivedWeightKg: null },
    after: {
      lotId: current.lotId,
      fromOrganisationId: current.fromOrganisationId,
      toOrganisationId: current.toOrganisationId,
      dispatchedWeightKg: current.dispatchedWeightKg.toFixed(3),
      receivedAt: receivedAt.toISOString(),
      receivedWeightKg: received.toFixed(3),
      lot: lotState(lot),
    },
  });
  return updated;
}
