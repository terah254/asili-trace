import {
  mirrorTopicMessageUrl,
  parseMirrorTopicMessage,
  PUBLIC_MIRROR_URLS,
  type HederaNetwork,
  type MirrorTopicMessage,
} from '@asili-trace/shared';
import {
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from '@hiero-ledger/sdk';
import type { Config } from './config.js';

// Talks to Hedera through the Hiero SDK, and reads Hedera's mirror node. The anchoring job only
// uses these two interfaces, so tests can replace them.

export interface HederaGateway {
  readonly network: HederaNetwork;
  /** The account that pays for every topic and message. The browser verifier checks it. */
  readonly operatorAccountId: string;
  /** Creates a topic whose submit key is the operator's key, so only we can post to it. */
  createTopic(memo: string): Promise<{ topicId: string }>;
  /** Posts a message and waits for Hedera to reach consensus on it. */
  submitMessage(
    topicId: string,
    message: string,
  ): Promise<{ transactionId: string; sequenceNumber: number }>;
  close(): void;
}

export interface MirrorNode {
  /** Null if the mirror node doesn't have the message yet. */
  getTopicMessage(topicId: string, sequenceNumber: number): Promise<MirrorTopicMessage | null>;
}

/** Hedera allows topic memos of up to 100 bytes. */
const MAX_MEMO_BYTES = 100;

/**
 * Connects to Hedera as the operator account, or returns null if anchoring isn't configured.
 * Throws if the key can't be read. The error never includes the key.
 */
export function hieroGateway(
  config: Pick<Config, 'HEDERA_NETWORK' | 'HEDERA_OPERATOR_ID' | 'HEDERA_OPERATOR_KEY'>,
): HederaGateway | null {
  const { HEDERA_NETWORK: network, HEDERA_OPERATOR_ID: operatorId } = config;
  if (!operatorId || !config.HEDERA_OPERATOR_KEY) return null;

  let key: PrivateKey;
  try {
    key = PrivateKey.fromStringDer(config.HEDERA_OPERATOR_KEY);
  } catch {
    throw new Error('HEDERA_OPERATOR_KEY is not a DER-encoded private key');
  }
  const client = Client.forName(network).setOperator(operatorId, key);

  return {
    network,
    operatorAccountId: operatorId,

    async createTopic(memo) {
      if (new TextEncoder().encode(memo).length > MAX_MEMO_BYTES) {
        throw new RangeError('Topic memos can have at most 100 bytes');
      }
      // There's no admin key, so nobody, including us, can delete the topic or change its
      // submit key.
      const response = await new TopicCreateTransaction()
        .setTopicMemo(memo)
        .setSubmitKey(key.publicKey)
        .setAutoRenewAccountId(operatorId)
        .execute(client);
      const receipt = await response.getReceipt(client);
      if (!receipt.topicId) throw new Error('Hedera returned no topic ID');
      return { topicId: receipt.topicId.toString() };
    },

    async submitMessage(topicId, message) {
      const response = await new TopicMessageSubmitTransaction()
        .setTopicId(topicId)
        .setMessage(message)
        // Anchor messages fit in one chunk. Splitting one would mean the mirror node's message
        // isn't the whole message.
        .setMaxChunks(1)
        .execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicSequenceNumber === null) {
        throw new Error('Hedera returned no sequence number');
      }
      return {
        transactionId: response.transactionId.toString(),
        sequenceNumber: receipt.topicSequenceNumber.toNumber(),
      };
    },

    close: () => client.close(),
  };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Reads topic messages from a mirror node's REST API. */
export function mirrorNode(
  config: Pick<Config, 'HEDERA_NETWORK' | 'HEDERA_MIRROR_URL'>,
  fetchImpl: Fetch = fetch,
): MirrorNode {
  const baseUrl = config.HEDERA_MIRROR_URL ?? PUBLIC_MIRROR_URLS[config.HEDERA_NETWORK];
  return {
    async getTopicMessage(topicId, sequenceNumber) {
      const response = await fetchImpl(mirrorTopicMessageUrl(baseUrl, topicId, sequenceNumber), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The mirror node returned HTTP ${response.status}`);
      const message = parseMirrorTopicMessage(await response.json());
      if (!message) throw new Error('The mirror node returned an unexpected topic message');
      return message;
    },
  };
}

/**
 * A short code for an error, safe to store and log: its name, plus Hedera's status if it has one,
 * such as `ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE`. Messages aren't used, in case one
 * ever contains something private.
 */
export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  const status = (error as { status?: unknown }).status;
  const code =
    status !== undefined && status !== null ? `${error.name}:${String(status)}` : error.name;
  return code.slice(0, 120);
}
