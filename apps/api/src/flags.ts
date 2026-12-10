import { v7 as uuidv7 } from 'uuid';
import { recordChange, type ChangeSource } from './changes.js';
import type { Tx } from './db.js';
import type { FlagSeverity } from './generated/prisma/client.js';

export type FlaggedEntity = 'plot' | 'farmer' | 'delivery' | 'lot' | 'payment';

/** A problem found by a check. The message must not include personal data. */
export interface FlagInput {
  readonly rule:
    | 'mocked_location'
    | 'gps_accuracy'
    | 'impossible_walking_speed'
    | 'area_too_small'
    | 'area_too_large'
    | 'plot_overlap'
    | 'duplicate_phone'
    | 'duplicate_national_id'
    | 'closure_window'
    | 'yield_ceiling'
    | 'mass_balance'
    | 'farmer_dispute'
    | 'maturity_failed'
    | 'anomaly'
    | 'deforestation_risk'
    | 'payment_unmatched'
    | 'payment_not_verified';
  readonly severity: FlagSeverity;
  readonly message: string;
  /** Records from the same cooperative that caused the flag. Never include anyone else's. */
  readonly relatedIds?: readonly string[];
}

/** Saves each flag with its own event, so that flags are anchored too (SPEC section 7.4). */
export async function raiseFlags(
  tx: Tx,
  source: ChangeSource,
  entity: { readonly type: FlaggedEntity; readonly id: string },
  organisationId: string,
  flags: readonly FlagInput[],
): Promise<void> {
  for (const { rule, severity, message } of flags) {
    const id = uuidv7();
    await tx.flag.create({
      data: {
        id,
        organisationId,
        entityType: entity.type,
        entityId: entity.id,
        rule,
        severity,
        message,
      },
    });
    await recordChange(tx, source, {
      action: 'flag.raised',
      entity: { type: 'flag', id },
      organisationId,
      after: { entity, rule, severity, status: 'open' },
    });
  }
}

/**
 * High-severity flags that nobody has explained or resolved yet. While a lot has any, it can't be
 * closed or dispatched (SPEC section 7.4).
 */
export function blockingFlags(tx: Tx, entity: { type: FlaggedEntity; id: string }) {
  return tx.flag.findMany({
    where: { entityType: entity.type, entityId: entity.id, severity: 'high', status: 'open' },
    select: { id: true, rule: true, message: true },
  });
}
