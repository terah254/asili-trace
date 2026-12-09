import { z } from 'zod';
import { canonicalJson, sha256Hex, type JsonValue } from './canonical.js';

/** Version of the event payload layout. Increase it whenever the layout changes. */
export const EVENT_SCHEMA_VERSION = 1;

export const eventTypes = [
  'organisation.created',
  'user.created',
  'user.deactivated',
  'device.registered',
  'device.revoked',
  'farmer.registered',
  'farmer.updated',
  'consent.given',
  'consent.withdrawn',
  'plot.mapped',
  'delivery.recorded',
  'flag.raised',
  'flag.explained',
  'flag.resolved',
  'lot.created',
  'lot.inputs_added',
  'lot.closed',
  'transformation.recorded',
  'dispatch.sent',
  'dispatch.received',
  'config.changed',
  'anchor_topic.created',
  'quality_test.recorded',
  'delivery.scored',
  'compliance_check.recorded',
  'payment.recorded',
  'payment.verified',
] as const;

export type EventType = (typeof eventTypes)[number];

/**
 * Event details. Numbers must be safe integers. Decimals, such as weights and areas, are
 * fixed-scale strings so they can't change when stored as jsonb and read back.
 */
export type EventData = { readonly [key: string]: JsonValue };

/** The exact content that is hashed. It must never contain personal data in readable form. */
export interface EventPayload {
  readonly v: typeof EVENT_SCHEMA_VERSION;
  readonly id: string;
  readonly type: EventType;
  /** UTC time in milliseconds, for example `2026-12-01T09:30:00.000Z`. */
  readonly at: string;
  readonly org: string | null;
  readonly entity: { readonly type: string; readonly id: string };
  readonly actor: { readonly user: string | null; readonly device: string | null };
  readonly data: EventData;
}

const eventPayloadSchema = z.strictObject({
  v: z.literal(EVENT_SCHEMA_VERSION),
  id: z.uuid(),
  type: z.enum(eventTypes),
  at: z.iso.datetime({ precision: 3 }),
  org: z.uuid().nullable(),
  entity: z.strictObject({ type: z.string().min(1), id: z.uuid() }),
  actor: z.strictObject({ user: z.uuid().nullable(), device: z.uuid().nullable() }),
  // Checked below. Zod would copy the object, and only the original must be hashed.
  data: z.custom<EventData>(
    (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  ),
});

/** Checks an event payload, then returns its RFC 8785 form and the SHA-256 hash of those bytes. */
export function hashEvent(payload: EventPayload): { canonical: string; hash: string } {
  eventPayloadSchema.parse(payload);
  // Runs first, so the number check below only ever sees plain, non-circular JSON.
  const canonical = canonicalJson({ ...payload });
  assertSafeNumbers(payload.data, 'data');
  return { canonical, hash: sha256Hex(canonical) };
}

function assertSafeNumbers(value: JsonValue, path: string): void {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`${path} must be a safe integer; use a string for decimals`);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertSafeNumbers(item, `${path}.${key}`);
  }
}
