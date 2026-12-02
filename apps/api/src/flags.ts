import { v7 as uuidv7 } from 'uuid';
import { recordChange, type ChangeSource } from './changes.js';
import type { Tx } from './db.js';
import type { FlagSeverity } from './generated/prisma/client.js';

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
    | 'duplicate_national_id';
  readonly severity: FlagSeverity;
  readonly message: string;
  /** Records from the same cooperative that caused the flag. Never include anyone else's. */
  readonly relatedIds?: readonly string[];
}

/** Saves each flag with its own event, so that flags are anchored too (SPEC section 7.4). */
export async function raiseFlags(
  tx: Tx,
  source: ChangeSource,
  entity: { readonly type: 'plot' | 'farmer'; readonly id: string },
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
