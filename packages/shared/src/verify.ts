import { parseAnchorMessage } from './anchor.js';
import { hashEvent, type EventPayload } from './event.js';
import { consensusTimestampToIso, type HederaNetwork, type MirrorTopicMessage } from './hedera.js';
import { verifyMerkleProof, type ProofStep } from './merkle.js';

// Public verification (SPEC section 7.3). The browser runs this with data from two places: our
// API, which it doesn't trust, and a public Hedera mirror node. It must give the right answer even
// if our API lies, so every claim from the API is recomputed or checked against Hedera, and the
// publisher's account comes from the verifier's own settings.

/** What our API says about an event. Nothing in it is trusted. */
export interface ClaimedEvent {
  readonly id: string;
  /** The hash the API says the event has. */
  readonly hash: string;
  readonly payload: unknown;
}

/** Where our API says the event was anchored. Nothing in it is trusted either. */
export interface ClaimedAnchor {
  readonly batchId: string;
  readonly network: string;
  readonly topicId: string;
  readonly sequenceNumber: number;
  readonly leafIndex: number;
  readonly proof: readonly ProofStep[];
}

/** The verifier's own settings. They must not come from our API. */
export interface VerifierSettings {
  readonly network: HederaNetwork;
  /** The Hedera account that pays for every anchor message, so only we can have posted it. */
  readonly publisherAccountId: string;
}

export type CheckName = 'contents' | 'batch' | 'hedera' | 'publisher';

export type FailureReason =
  | 'invalid_payload'
  | 'wrong_event'
  | 'hash_mismatch'
  | 'not_in_batch'
  | 'not_found'
  | 'wrong_network'
  | 'not_an_anchor'
  | 'different_batch'
  | 'unknown_publisher';

export interface CheckResult {
  readonly name: CheckName;
  readonly ok: boolean;
  readonly reason?: FailureReason;
}

export interface EventVerification {
  /** True only if every check passed. */
  readonly ok: boolean;
  readonly checks: readonly CheckResult[];
  /** When Hedera recorded the batch, as an ISO time, if the anchor message was found. */
  readonly anchoredAt: string | null;
}

const pass = (name: CheckName): CheckResult => ({ name, ok: true });
const fail = (name: CheckName, reason: FailureReason): CheckResult => ({ name, ok: false, reason });

/** Hashes the payload ourselves. It must be a well-formed event with the requested ID. */
function recomputeHash(
  requestedId: string,
  payload: unknown,
): { readonly hash: string } | { readonly reason: FailureReason } {
  try {
    const { hash } = hashEvent(payload as EventPayload);
    return (payload as EventPayload).id === requestedId ? { hash } : { reason: 'wrong_event' };
  } catch {
    return { reason: 'invalid_payload' };
  }
}

/**
 * Checks one anchored event. `message` is what the mirror node returned for the claimed topic and
 * sequence number, or null if it had nothing there.
 */
export function verifyAnchoredEvent(input: {
  readonly requestedId: string;
  readonly event: ClaimedEvent;
  readonly anchor: ClaimedAnchor;
  readonly message: MirrorTopicMessage | null;
  readonly settings: VerifierSettings;
}): EventVerification {
  const { anchor, message, settings } = input;

  // 1. The contents: hash the payload ourselves.
  const computed = recomputeHash(input.requestedId, input.event.payload);
  const hash = 'hash' in computed ? computed.hash : null;
  const contents =
    'reason' in computed
      ? fail('contents', computed.reason)
      : computed.hash === input.event.hash
        ? pass('contents')
        : fail('contents', 'hash_mismatch');

  // 2. Hedera: the message must be at the claimed place, on our network, for the claimed batch.
  const anchorMessage = message ? parseAnchorMessage(message.text) : null;
  let hedera: CheckResult;
  if (anchor.network !== settings.network) hedera = fail('hedera', 'wrong_network');
  else if (
    !message ||
    message.topicId !== anchor.topicId ||
    message.sequenceNumber !== anchor.sequenceNumber
  ) {
    hedera = fail('hedera', 'not_found');
  } else if (!anchorMessage) hedera = fail('hedera', 'not_an_anchor');
  else if (anchorMessage.batch !== anchor.batchId) hedera = fail('hedera', 'different_batch');
  else hedera = pass('hedera');

  // 3. The publisher: only our account can have paid for the message.
  const publisher =
    message && message.payerAccountId === settings.publisherAccountId
      ? pass('publisher')
      : fail('publisher', 'unknown_publisher');

  // 4. The batch: our recomputed hash, the proof, and the root and size that Hedera recorded.
  const batch =
    hash !== null &&
    anchorMessage &&
    verifyMerkleProof({
      eventHash: hash,
      leafIndex: anchor.leafIndex,
      leafCount: anchorMessage.n,
      proof: anchor.proof,
      root: anchorMessage.root,
    })
      ? pass('batch')
      : fail('batch', 'not_in_batch');

  const checks = [contents, batch, hedera, publisher];
  return {
    ok: checks.every((check) => check.ok),
    checks,
    anchoredAt: message && hedera.ok ? consensusTimestampToIso(message.consensusTimestamp) : null,
  };
}

// --- What the public endpoints return ------------------------------------------------------------

/** `GET /verify/:id`. */
export interface VerifiableEvent {
  readonly event: {
    readonly id: string;
    readonly type: string;
    readonly at: string;
    readonly hash: string;
    readonly payload: unknown;
  };
  /** Null until the event is in a batch. */
  readonly anchor: {
    readonly status: 'pending' | 'submitted' | 'confirmed' | 'failed';
    readonly batchId: string;
    readonly root: string;
    readonly eventCount: number;
    readonly from: string;
    readonly to: string;
    readonly network: string;
    readonly topicId: string;
    /** Null until Hedera accepts the batch. */
    readonly sequenceNumber: number | null;
    readonly transactionId: string | null;
    /** Null until the mirror node confirms the batch. */
    readonly consensusTimestamp: string | null;
    readonly leafIndex: number;
    readonly proof: readonly ProofStep[];
  } | null;
}

export interface PublicLot {
  readonly id: string;
  readonly code: string;
  readonly crop: string;
  readonly productForm: string;
}

/** `GET /verify/lot/:lot`: the events in a lot's history, oldest first. */
export interface VerifiableLot {
  readonly lot: PublicLot;
  readonly events: readonly VerifiableEvent[];
}

export interface OriginStep {
  readonly at: string;
  readonly step: 'processed' | 'dispatched' | 'received';
  readonly organisation: string;
  readonly process?: string;
  readonly to?: string;
}

/** `GET /origin/:lot`, for the QR origin page. No personal data. */
export interface OriginSummary {
  readonly lot: PublicLot;
  readonly region: {
    readonly counties: readonly string[];
    readonly cooperatives: readonly string[];
  };
  /** Dates in Kenya, such as 2026-12-04. */
  readonly harvest: { readonly from: string; readonly to: string } | null;
  readonly steps: readonly OriginStep[];
  readonly anchoring: {
    readonly network: string;
    readonly events: number;
    readonly confirmed: number;
  };
}
