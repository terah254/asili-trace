import {
  EVENT_SCHEMA_VERSION,
  hashCanonicalJson,
  hashEvent,
  type EventData,
  type EventType,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from './db.js';
import type { Prisma } from './generated/prisma/client.js';

/** Who made a change, and in which request. Empty values mean the platform itself. */
export interface ChangeSource {
  readonly userId: string | null;
  readonly deviceId: string | null;
  readonly requestId: string | null;
}

export interface AuditEntry {
  readonly action: string;
  readonly entity: { readonly type: string; readonly id: string };
  readonly organisationId: string | null;
  /** State before and after the change. Personal fields must be HMACs. Only hashes are stored. */
  readonly before?: EventData | null;
  readonly after?: EventData | null;
}

export interface Change extends AuditEntry {
  readonly action: EventType;
  readonly after: EventData;
  /** Event details, if they must differ from `after`. Personal fields must be HMACs. */
  readonly data?: EventData;
}

/**
 * Adds an audit entry without an event. Used for sign-in activity, which changes no traceability
 * records. Pass the transaction that makes the change, so both are saved or neither is.
 */
export async function recordAudit(
  tx: Tx,
  source: ChangeSource,
  entry: AuditEntry,
  at = new Date(),
): Promise<void> {
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      actorUserId: source.userId,
      actorDeviceId: source.deviceId,
      organisationId: entry.organisationId,
      action: entry.action,
      entityType: entry.entity.type,
      entityId: entry.entity.id,
      beforeHash: entry.before ? hashCanonicalJson(entry.before) : null,
      afterHash: entry.after ? hashCanonicalJson(entry.after) : null,
      requestId: source.requestId,
      at,
    },
  });
}

/**
 * Saves the event and audit entry for a change. Always pass the transaction that makes the change
 * (SPEC section 7.1), so that all of them are saved or none are.
 */
export async function recordChange(tx: Tx, source: ChangeSource, change: Change): Promise<void> {
  const at = new Date();
  const payload = {
    v: EVENT_SCHEMA_VERSION,
    id: uuidv7(),
    type: change.action,
    at: at.toISOString(),
    org: change.organisationId,
    entity: change.entity,
    actor: { user: source.userId, device: source.deviceId },
    data: change.data ?? change.after,
  } as const;
  const { canonical, hash } = hashEvent(payload);

  await tx.event.create({
    data: {
      id: payload.id,
      organisationId: payload.org,
      type: payload.type,
      entityType: payload.entity.type,
      entityId: payload.entity.id,
      // Parsed from the hashed text, so the stored payload can't differ from what was hashed.
      canonicalPayload: JSON.parse(canonical) as Prisma.InputJsonObject,
      eventHash: hash,
      createdAt: at,
    },
  });
  await recordAudit(tx, source, change, at);
}
