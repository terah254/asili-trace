import { z } from 'zod';

// Hedera details shared by the API, which anchors batches, and the browser verifier, which checks
// them against a public mirror node without trusting our API.

export const hederaNetworks = ['testnet', 'mainnet'] as const;
export type HederaNetwork = (typeof hederaNetworks)[number];

/**
 * Hedera's public mirror nodes, from its documentation. Both allow requests from any web page
 * (`Access-Control-Allow-Origin: *`), which the browser verifier needs.
 */
export const PUBLIC_MIRROR_URLS: Readonly<Record<HederaNetwork, string>> = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};

/** An account or topic ID such as `0.0.12345` (shard.realm.number), without a checksum. */
export const hederaEntityId = z.string().regex(/^\d{1,10}\.\d{1,10}\.\d{1,19}$/);

/** A consensus timestamp from the mirror node: seconds and nanoseconds, such as `1712345678.000000001`. */
export const consensusTimestamp = z.string().regex(/^\d{1,12}\.\d{9}$/);

/** The fields we use from `GET /api/v1/topics/{topicId}/messages/{sequenceNumber}`. */
const mirrorTopicMessageSchema = z.object({
  consensus_timestamp: consensusTimestamp,
  /** Base64. */
  message: z.base64(),
  payer_account_id: hederaEntityId,
  sequence_number: z.number().int().positive(),
  topic_id: hederaEntityId,
});

export interface MirrorTopicMessage {
  readonly consensusTimestamp: string;
  readonly payerAccountId: string;
  readonly sequenceNumber: number;
  readonly topicId: string;
  /** The message, decoded from base64 as UTF-8. */
  readonly text: string;
}

/** The mirror node address of one topic message. */
export function mirrorTopicMessageUrl(
  mirrorUrl: string,
  topicId: string,
  sequenceNumber: number,
): string {
  const base = mirrorUrl.replace(/\/+$/, '');
  return `${base}/api/v1/topics/${encodeURIComponent(topicId)}/messages/${sequenceNumber}`;
}

/** Reads a mirror node response. Returns null if it isn't a well-formed topic message. */
export function parseMirrorTopicMessage(json: unknown): MirrorTopicMessage | null {
  const result = mirrorTopicMessageSchema.safeParse(json);
  if (!result.success) return null;
  const text = decodeBase64Utf8(result.data.message);
  if (text === null) return null;
  return {
    consensusTimestamp: result.data.consensus_timestamp,
    payerAccountId: result.data.payer_account_id,
    sequenceNumber: result.data.sequence_number,
    topicId: result.data.topic_id,
    text,
  };
}

/**
 * Browsers and Node.js both have these. They're typed here because the package's TypeScript settings
 * leave out both platforms' own types, so shared code can't use anything only one of them has.
 */
const platform = globalThis as unknown as {
  atob(data: string): string;
  TextDecoder: new (
    label: string,
    options: { fatal: boolean },
  ) => {
    decode(bytes: Uint8Array): string;
  };
};

/** Decodes base64 as strict UTF-8. */
function decodeBase64Utf8(base64: string): string | null {
  try {
    const binary = platform.atob(base64);
    const bytes = Uint8Array.from(binary, (char: string) => char.charCodeAt(0));
    return new platform.TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** A consensus timestamp as an ISO 8601 time in UTC, to the millisecond. */
export function consensusTimestampToIso(timestamp: string): string {
  const [seconds, nanoseconds] = timestamp.split('.');
  const milliseconds = Number(seconds) * 1000 + Math.floor(Number(nanoseconds) / 1_000_000);
  return new Date(milliseconds).toISOString();
}
