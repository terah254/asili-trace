import type { RecordPaymentInput } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Actor } from './auth/access.js';
import { recordChange, type ChangeSource } from './changes.js';
import type { Config } from './config.js';
import type { Db, Tx } from './db.js';
import { ApiError, unprocessable } from './errors.js';
import { raiseFlags } from './flags.js';
import { Prisma, type Payment, type PaymentMatchMethod } from './generated/prisma/client.js';
import type { Privacy } from './privacy.js';
import { pastTime } from './routes/common.js';
import { paymentText } from './sms.js';
import {
  amountCents,
  deliveryReceiptCodes,
  otherPartyPhone,
  readStatement,
  statementTime,
  type StatementRow,
} from './statement.js';

// Payments to farmers (SPEC section 7.9). Managers record payments that were made on M-Pesa,
// by hand or from the cooperative's M-Pesa statement. The platform never moves money. Each
// payment is matched to the deliveries it paid for, and the farmer gets an SMS.

export interface PaymentFarmer {
  id: string;
  cooperativeId: string;
  phoneEncrypted: string | null;
  preferredLanguage: 'en' | 'sw';
}

/** What to record. The farmer must already be checked to be in the manager's cooperative. */
export interface NewPayment {
  readonly farmer: PaymentFarmer;
  readonly amountKesCents: number;
  readonly mpesaReceiptCode: string;
  readonly paidAt: Date;
  readonly source: 'manual' | 'statement_import';
  readonly deliveryIds?: readonly string[];
  readonly deliveryReceiptCodes?: readonly string[];
}

interface Matched {
  readonly method: PaymentMatchMethod;
  readonly deliveries: { id: string; weightKg: Prisma.Decimal }[];
}

/**
 * Chooses the deliveries a payment was for:
 * 1. the ones the manager chose, or
 * 2. those whose delivery receipt codes the statement mentions, or else
 * 3. every unpaid delivery of the farmer's up to the payment's time.
 * Chosen deliveries must be the farmer's and unpaid. The farmer's deliveries are locked first,
 * so two payments can't take the same ones.
 */
async function matchDeliveries(tx: Tx, payment: NewPayment): Promise<Matched> {
  const unpaid = await tx.$queryRaw<
    { id: string; receiptCode: string; weightKg: Prisma.Decimal; deliveredAt: Date }[]
  >`
    SELECT d."id", d."receipt_code" AS "receiptCode", d."weight_kg" AS "weightKg",
      d."delivered_at" AS "deliveredAt"
    FROM "delivery" d
    WHERE d."farmer_id" = ${payment.farmer.id}::uuid
      AND NOT EXISTS (SELECT 1 FROM "payment_delivery" pd WHERE pd."delivery_id" = d."id")
    ORDER BY d."delivered_at", d."id"
    FOR UPDATE OF d`;

  if (payment.deliveryIds) {
    const byId = new Map(unpaid.map((delivery) => [delivery.id, delivery]));
    const missing = payment.deliveryIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw unprocessable(
        'deliveries_not_payable',
        `These deliveries aren't this farmer's, or are already paid: ${missing.join(', ')}`,
      );
    }
    return {
      method: 'chosen',
      deliveries: [...new Set(payment.deliveryIds)].map((id) => byId.get(id)!),
    };
  }
  const codes = new Set(payment.deliveryReceiptCodes ?? []);
  const byCode = unpaid.filter((delivery) => codes.has(delivery.receiptCode));
  if (byCode.length > 0) return { method: 'receipt_codes', deliveries: byCode };
  const upTo = unpaid.filter((delivery) => delivery.deliveredAt <= payment.paidAt);
  return upTo.length > 0
    ? { method: 'up_to_payment_date', deliveries: upTo }
    : { method: 'none', deliveries: [] };
}

/** Saves a payment, its deliveries, its event, any flag and the farmer's SMS. */
export async function savePayment(
  tx: Tx,
  config: Pick<Config, 'AT_USSD_CODE'>,
  privacy: Privacy,
  source: ChangeSource & { readonly userId: string },
  payment: NewPayment,
): Promise<Payment> {
  const existing = await tx.payment.findUnique({
    where: { mpesaReceiptCode: payment.mpesaReceiptCode },
  });
  if (existing) {
    throw new ApiError(
      409,
      'payment_exists',
      'A payment with this M-Pesa receipt code is recorded',
    );
  }
  const matched = await matchDeliveries(tx, payment);
  const id = uuidv7();
  const saved = await tx.payment.create({
    data: {
      id,
      cooperativeId: payment.farmer.cooperativeId,
      farmerId: payment.farmer.id,
      amountKesCents: payment.amountKesCents,
      mpesaReceiptCode: payment.mpesaReceiptCode,
      paidAt: payment.paidAt,
      source: payment.source,
      matchMethod: matched.method,
      recordedById: source.userId,
      deliveries: { create: matched.deliveries.map((delivery) => ({ deliveryId: delivery.id })) },
    },
  });
  const weight = matched.deliveries.reduce(
    (total, delivery) => total.plus(delivery.weightKg),
    new Prisma.Decimal(0),
  );

  // The receipt code identifies a person's M-Pesa transaction, so the event has its HMAC.
  await recordChange(tx, source, {
    action: 'payment.recorded',
    entity: { type: 'payment', id },
    organisationId: payment.farmer.cooperativeId,
    after: {
      farmerId: payment.farmer.id,
      amountKesCents: payment.amountKesCents,
      mpesaReceiptHmac: privacy.hmac(payment.mpesaReceiptCode),
      paidAt: payment.paidAt.toISOString(),
      source: payment.source,
      matchMethod: matched.method,
      deliveryIds: matched.deliveries.map((delivery) => delivery.id),
    },
  });

  if (matched.method === 'none') {
    await raiseFlags(tx, source, { type: 'payment', id }, payment.farmer.cooperativeId, [
      {
        rule: 'payment_unmatched',
        severity: 'medium',
        message:
          'No unpaid deliveries could be matched to this payment. Check which deliveries it was for.',
      },
    ]);
  }

  const consented = await tx.consent.count({
    where: { farmerId: payment.farmer.id, withdrawnAt: null },
  });
  if (payment.farmer.phoneEncrypted && config.AT_USSD_CODE && consented > 0) {
    const cooperative = await tx.organisation.findUniqueOrThrow({
      where: { id: payment.farmer.cooperativeId },
    });
    await tx.smsMessage.create({
      data: {
        id: uuidv7(),
        farmerId: payment.farmer.id,
        paymentId: id,
        purpose: 'payment_receipt',
        language: payment.farmer.preferredLanguage,
        body: paymentText(payment.farmer.preferredLanguage, {
          cooperativeName: cooperative.name,
          paidAt: payment.paidAt,
          amountKesCents: payment.amountKesCents,
          mpesaReceiptCode: payment.mpesaReceiptCode,
          deliveries: matched.deliveries.length,
          weightKg: weight.toFixed(3),
          ussdCode: config.AT_USSD_CODE,
        }),
      },
    });
  }
  return saved;
}

/** "1234.5" shillings as 123450 cents, without floating-point rounding. */
export function shillingsToCents(amount: string): number {
  const [shillings = '0', cents = ''] = amount.split('.');
  return Number(shillings) * 100 + Number(cents.padEnd(2, '0'));
}

/** Records a payment a manager typed in. */
export async function recordPayment(
  tx: Tx,
  config: Pick<Config, 'AT_USSD_CODE'>,
  privacy: Privacy,
  actor: Actor,
  source: ChangeSource & { readonly userId: string },
  input: RecordPaymentInput,
): Promise<Payment> {
  const farmer = await tx.farmer.findFirst({
    where: { id: input.farmerId, cooperativeId: actor.organisationId ?? '' },
  });
  if (!farmer) throw new ApiError(404, 'not_found', 'Not found');
  return savePayment(tx, config, privacy, source, {
    farmer,
    amountKesCents: shillingsToCents(input.amountKes),
    mpesaReceiptCode: input.mpesaReceiptCode,
    paidAt: pastTime(input.paidAt, 'paidAt'),
    source: 'manual',
    ...(input.deliveryIds ? { deliveryIds: input.deliveryIds } : {}),
  });
}

export interface ImportedRow {
  readonly line: number;
  readonly outcome: 'recorded' | 'already_recorded' | 'skipped';
  /** Why a row was skipped. Never names a person. */
  readonly reason?: string;
  readonly paymentId?: string;
  readonly farmerId?: string;
  readonly amountKesCents?: number;
  readonly matchMethod?: PaymentMatchMethod;
  readonly deliveries?: number;
}

type RowPlan =
  | { readonly skip: string }
  | {
      readonly farmer: PaymentFarmer;
      readonly receipt: string;
      readonly amountKesCents: number;
      readonly paidAt: Date;
      readonly codes: string[];
    };

/** Works out what to record for a statement row, or why it's skipped. */
async function planRow(
  db: Tx,
  privacy: Privacy,
  cooperativeId: string,
  row: StatementRow,
): Promise<RowPlan> {
  const amount = amountCents(row.withdrawn);
  if (!amount) return { skip: 'Not a payment out of the account' };
  if (row.status && !/^completed$/i.test(row.status)) {
    return { skip: `Its status is "${row.status.slice(0, 30)}", not Completed` };
  }
  const receipt = row.receipt.toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(receipt)) return { skip: 'The receipt number is not valid' };
  const paidAt = statementTime(row.completedAt);
  if (!paidAt) return { skip: 'The completion time is not a date this import reads' };
  if (paidAt.getTime() > Date.now() + 5 * 60_000) return { skip: 'The time is in the future' };
  const phone = otherPartyPhone(row.otherParty);
  if (!phone) return { skip: 'No full phone number in Other Party Info' };

  const farmers = await db.farmer.findMany({
    where: { cooperativeId, phoneHmac: privacy.hmac(phone) },
  });
  // Several farmers can share a phone. The member number in the account reference picks one.
  const digits = (value: string) => value.replace(/\D/g, '');
  const chosen =
    farmers.length > 1
      ? farmers.filter(
          (farmer) =>
            digits(farmer.memberNumber) !== '' &&
            digits(row.account) === digits(farmer.memberNumber),
        )
      : farmers;
  if (farmers.length === 0) return { skip: 'No farmer in this cooperative has that phone number' };
  if (chosen.length !== 1 || !chosen[0]) {
    return { skip: 'Several farmers share that phone. Put the member number in A/C No.' };
  }
  return {
    farmer: chosen[0],
    receipt,
    amountKesCents: amount,
    paidAt,
    codes: deliveryReceiptCodes(row.account, row.details),
  };
}

/**
 * Imports a statement. Each row is saved on its own, so one bad row doesn't stop the others.
 * A row whose receipt is already recorded is skipped, so the same statement can be imported
 * again. With `preview`, nothing is saved. Names in the statement are never stored.
 */
export async function importStatement(
  db: Db,
  config: Pick<Config, 'AT_USSD_CODE'>,
  privacy: Privacy,
  actor: Actor,
  source: ChangeSource & { readonly userId: string },
  csv: string,
  preview: boolean,
): Promise<ImportedRow[]> {
  const cooperativeId = actor.organisationId ?? '';
  const results: ImportedRow[] = [];
  for (const row of readStatement(csv)) {
    const plan = await planRow(db, privacy, cooperativeId, row);
    if ('skip' in plan) {
      results.push({ line: row.line, outcome: 'skipped', reason: plan.skip });
      continue;
    }
    const common = {
      line: row.line,
      farmerId: plan.farmer.id,
      amountKesCents: plan.amountKesCents,
    };
    const recorded = await db.payment.findUnique({ where: { mpesaReceiptCode: plan.receipt } });
    if (recorded) {
      results.push({ ...common, outcome: 'already_recorded', paymentId: recorded.id });
      continue;
    }
    const payment: NewPayment = {
      farmer: plan.farmer,
      amountKesCents: plan.amountKesCents,
      mpesaReceiptCode: plan.receipt,
      paidAt: plan.paidAt,
      source: 'statement_import',
      deliveryReceiptCodes: plan.codes,
    };
    try {
      const outcome = await db.$transaction(async (tx) => {
        if (preview) {
          const matched = await matchDeliveries(tx, payment);
          return { matchMethod: matched.method, deliveries: matched.deliveries.length };
        }
        const saved = await savePayment(tx, config, privacy, source, payment);
        const deliveries = await tx.paymentDelivery.count({ where: { paymentId: saved.id } });
        return { paymentId: saved.id, matchMethod: saved.matchMethod, deliveries };
      });
      results.push({ ...common, outcome: 'recorded', ...outcome });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'payment_exists') {
        results.push({ ...common, outcome: 'already_recorded' });
      } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Another import saved the same payment or deliveries at the same moment.
        results.push({ ...common, outcome: 'skipped', reason: 'Recorded by another import' });
      } else {
        throw error;
      }
    }
  }
  return results;
}

/** A payment as the API returns it. The farmer's name isn't included. */
export function paymentView(
  payment: Payment & {
    deliveries: { deliveryId: string; delivery: { weightKg: Prisma.Decimal } }[];
    farmer: { memberNumber: string };
  },
) {
  return {
    id: payment.id,
    farmerId: payment.farmerId,
    memberNumber: payment.farmer.memberNumber,
    amountKes: (payment.amountKesCents / 100).toFixed(2),
    amountKesCents: payment.amountKesCents,
    mpesaReceiptCode: payment.mpesaReceiptCode,
    paidAt: payment.paidAt.toISOString(),
    source: payment.source,
    matchMethod: payment.matchMethod,
    deliveryIds: payment.deliveries.map(({ deliveryId }) => deliveryId),
    weightKg: payment.deliveries
      .reduce((total, { delivery }) => total.plus(delivery.weightKg), new Prisma.Decimal(0))
      .toFixed(3),
    verificationStatus: payment.verificationStatus,
    verificationResult: payment.verificationResult,
    verifiedAt: payment.verifiedAt?.toISOString() ?? null,
    createdAt: payment.createdAt.toISOString(),
  };
}

export const paymentInclude = {
  deliveries: { include: { delivery: { select: { weightKg: true } } } },
  farmer: { select: { memberNumber: true } },
} as const satisfies Prisma.PaymentInclude;
