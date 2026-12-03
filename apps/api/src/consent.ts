import { sha256Hex, type ConsentChannel } from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { recordChange, type ChangeSource } from './changes.js';
import type { Tx } from './db.js';
import { ApiError, unprocessable } from './errors.js';
import { pastTime } from './routes/common.js';
import { cancelPendingSms } from './sms.js';

/**
 * Stops the request if the farmer has no active consent. Call this in the same transaction that
 * creates the record.
 *
 * FOR SHARE keeps the consent row from changing until the transaction ends. A withdrawal at the
 * same time therefore either waits for this record or prevents it. A database trigger applies the
 * same rule.
 */
export async function requireActiveConsent(tx: Tx, farmerId: string): Promise<void> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT "id" FROM "consent"
    WHERE "farmer_id" = ${farmerId}::uuid AND "withdrawn_at" IS NULL
    FOR SHARE`;
  if (rows.length === 0) {
    throw unprocessable(
      'consent_required',
      'This farmer has not given consent or has withdrawn it',
    );
  }
}

/**
 * Makes changes to a farmer's consent run one at a time. A plain FOR UPDATE could deadlock: saving
 * a plot locks the consent first, and its foreign key then needs a shared lock on the farmer.
 * FOR NO KEY UPDATE doesn't block that shared lock.
 */
async function lockFarmer(tx: Tx, farmerId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "farmer" WHERE "id" = ${farmerId}::uuid FOR NO KEY UPDATE`;
}

/** Records new consent. The caller must have checked that the farmer is in the user's scope. */
export async function giveConsent(
  tx: Tx,
  source: ChangeSource,
  farmer: { id: string; cooperativeId: string },
  consent: { textVersion: string; channel: ConsentChannel; givenAt: string },
): Promise<void> {
  await lockFarmer(tx, farmer.id);

  const givenAt = pastTime(consent.givenAt, 'givenAt');
  const text = await tx.consentText.findUnique({ where: { version: consent.textVersion } });
  if (!text)
    throw unprocessable('unknown_consent_text', 'This consent text version does not exist');

  // The active consent if there is one, or otherwise the most recent withdrawal.
  const latest = await tx.consent.findFirst({
    where: { farmerId: farmer.id },
    orderBy: { withdrawnAt: { sort: 'desc', nulls: 'first' } },
  });
  if (latest && !latest.withdrawnAt) {
    throw new ApiError(409, 'consent_already_active', 'This farmer already has active consent');
  }
  // Otherwise an old consent form could be used to undo a withdrawal.
  if (latest?.withdrawnAt && givenAt <= latest.withdrawnAt) {
    throw unprocessable(
      'consent_before_withdrawal',
      'New consent must be given after the last withdrawal',
    );
  }

  const created = await tx.consent.create({
    data: {
      id: uuidv7(),
      farmerId: farmer.id,
      textVersion: text.version,
      channel: consent.channel,
      givenAt,
      recordedById: source.userId,
    },
  });
  await recordChange(tx, source, {
    action: 'consent.given',
    entity: { type: 'consent', id: created.id },
    organisationId: farmer.cooperativeId,
    after: {
      farmerId: farmer.id,
      textVersion: text.version,
      // Proves exactly which wording the farmer agreed to.
      textHash: sha256Hex(text.body),
      channel: consent.channel,
      givenAt: givenAt.toISOString(),
    },
  });
}

/** Records a withdrawal. Existing records are kept, but new ones are refused. */
export async function withdrawConsent(
  tx: Tx,
  source: ChangeSource,
  farmer: { id: string; cooperativeId: string },
  channel: ConsentChannel,
): Promise<void> {
  await lockFarmer(tx, farmer.id);
  // Waits for any plots or deliveries being saved, so the withdrawal time comes after them.
  await tx.$queryRaw`
    SELECT "id" FROM "consent"
    WHERE "farmer_id" = ${farmer.id}::uuid AND "withdrawn_at" IS NULL
    FOR UPDATE`;

  const active = await tx.consent.findFirst({
    where: { farmerId: farmer.id, withdrawnAt: null },
  });
  if (!active) {
    throw new ApiError(409, 'no_active_consent', 'This farmer has no active consent to withdraw');
  }

  // Never before givenAt, even if another server's clock was slightly ahead.
  const withdrawnAt = new Date(Math.max(Date.now(), active.givenAt.getTime()));
  await tx.consent.update({
    where: { id: active.id },
    data: {
      withdrawnAt,
      withdrawalChannel: channel,
      withdrawalRecordedById: source.userId,
    },
  });
  // Stop processing new data and SMS for the farmer (SPEC section 6).
  await cancelPendingSms(tx, farmer.id);

  const common = {
    farmerId: farmer.id,
    textVersion: active.textVersion,
    givenAt: active.givenAt.toISOString(),
  };
  await recordChange(tx, source, {
    action: 'consent.withdrawn',
    entity: { type: 'consent', id: active.id },
    organisationId: farmer.cooperativeId,
    before: { ...common, withdrawnAt: null, withdrawalChannel: null },
    after: {
      ...common,
      withdrawnAt: withdrawnAt.toISOString(),
      withdrawalChannel: channel,
    },
  });
}
