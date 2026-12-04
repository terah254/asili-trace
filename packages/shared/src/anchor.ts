import { utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';

// The message posted to a Hedera topic for each batch (SPEC section 7.2). It holds the batch's
// Merkle root and non-personal metadata only. It never contains events, names or locations.

export const ANCHOR_MESSAGE_VERSION = 1;

/** The spec asks for messages under 1,024 bytes, which also fits Hedera's single-chunk limit. */
export const MAX_ANCHOR_MESSAGE_BYTES = 1023;

export interface AnchorMessage {
  readonly v: typeof ANCHOR_MESSAGE_VERSION;
  /** The batch's ID. */
  readonly batch: string;
  /** The Merkle root, as lowercase hex. */
  readonly root: string;
  /** How many events the batch has. */
  readonly n: number;
  /** When the first and last events were created, in UTC to the millisecond. */
  readonly from: string;
  readonly to: string;
}

const anchorMessageSchema = z.strictObject({
  v: z.literal(ANCHOR_MESSAGE_VERSION),
  batch: z.uuid(),
  root: z.string().regex(/^[0-9a-f]{64}$/),
  n: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  from: z.iso.datetime({ precision: 3 }),
  to: z.iso.datetime({ precision: 3 }),
});

/** Compact JSON with the keys in a fixed order, so the same batch always gives the same text. */
export function formatAnchorMessage(message: AnchorMessage): string {
  const { v, batch, root, n, from, to } = anchorMessageSchema.parse(message);
  const text = JSON.stringify({ v, batch, root, n, from, to });
  if (utf8ToBytes(text).length > MAX_ANCHOR_MESSAGE_BYTES) {
    throw new RangeError('The anchor message is too long');
  }
  return text;
}

/** Reads a message from a topic. Returns null if it isn't a version 1 anchor message. */
export function parseAnchorMessage(text: string): AnchorMessage | null {
  try {
    const result = anchorMessageSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
