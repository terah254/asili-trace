import {
  complianceVerdictSchema,
  mirrorTopicMessageUrl,
  parseMirrorTopicMessage,
  riskLevelLabels,
  verifyAnchoredEvent,
  verifyVerdictSignature,
  type ComplianceVerdict,
  type CheckName,
  type EventVerification,
  type FailureReason,
  type MirrorTopicMessage,
  type VerifiableEvent,
} from '@asili-trace/shared';
import type { VerifierConfig } from './settings';

// Runs in the browser. Our API's answer is only a claim: every part of it is recomputed or checked
// against Hedera's mirror node, which the browser asks directly.

export type EventStatus =
  /** Not in a batch yet. Batches are made every few minutes. */
  | { readonly kind: 'not_anchored' }
  /** In a batch that Hedera hasn't accepted yet. */
  | { readonly kind: 'waiting'; readonly batchStatus: string }
  /** This site doesn't know which account publishes our anchors, so it can't check. */
  | { readonly kind: 'not_configured' }
  /** The mirror node couldn't be reached. This says nothing about the record. */
  | { readonly kind: 'mirror_unavailable'; readonly mirrorUrl: string }
  | { readonly kind: 'checked'; readonly result: EventVerification; readonly mirrorUrl: string };

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function readMirror(url: string, fetchImpl: Fetch): Promise<MirrorTopicMessage | null> {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The mirror node returned HTTP ${response.status}`);
  // An answer that isn't a topic message counts as no message there.
  return parseMirrorTopicMessage(await response.json());
}

/** Checks events against the mirror node. Each batch's message is fetched once. */
export async function checkEvents(
  items: readonly VerifiableEvent[],
  config: VerifierConfig,
  fetchImpl: Fetch = fetch,
): Promise<EventStatus[]> {
  const messages = new Map<string, Promise<MirrorTopicMessage | null>>();
  return Promise.all(
    items.map(async (item): Promise<EventStatus> => {
      const anchor = item.anchor;
      if (!anchor) return { kind: 'not_anchored' };
      if (anchor.sequenceNumber === null) return { kind: 'waiting', batchStatus: anchor.status };
      const publisherAccountId = config.publisherAccountId;
      if (!publisherAccountId) return { kind: 'not_configured' };

      const mirrorUrl = mirrorTopicMessageUrl(
        config.mirrorUrl,
        anchor.topicId,
        anchor.sequenceNumber,
      );
      let message = messages.get(mirrorUrl);
      if (!message) {
        message = readMirror(mirrorUrl, fetchImpl);
        messages.set(mirrorUrl, message);
      }
      try {
        const result = verifyAnchoredEvent({
          requestedId: item.event.id,
          event: item.event,
          anchor: { ...anchor, sequenceNumber: anchor.sequenceNumber },
          message: await message,
          settings: { network: config.network, publisherAccountId },
        });
        return { kind: 'checked', result, mirrorUrl };
      } catch {
        return { kind: 'mirror_unavailable', mirrorUrl };
      }
    }),
  );
}

/** What each check means, in plain language. */
export const CHECK_TITLES: Readonly<Record<CheckName, string>> = {
  contents: 'The record matches its fingerprint',
  batch: 'The fingerprint is in a batch anchored on Hedera',
  hedera: 'Hedera has the batch',
  publisher: 'Asili Trace posted it',
};

/** Why a check failed, in plain language. */
export function failureText(reason: FailureReason, config: VerifierConfig): string {
  switch (reason) {
    case 'invalid_payload':
      return 'The record is not in the expected format.';
    case 'wrong_event':
      return 'The server sent a different record from the one asked for.';
    case 'hash_mismatch':
      return 'The record’s contents don’t match its fingerprint, so something has changed it.';
    case 'not_in_batch':
      return 'The record’s fingerprint is not part of the batch that Hedera recorded. The record has changed since it was anchored, or its proof is wrong.';
    case 'not_found':
      return 'Hedera has no message where the server says the batch is.';
    case 'wrong_network':
      return `The batch is said to be on another network. This site checks Hedera ${config.network}.`;
    case 'not_an_anchor':
      return 'The message on Hedera is not an Asili Trace batch.';
    case 'different_batch':
      return 'The message on Hedera is for a different batch.';
    case 'unknown_publisher':
      return `The message on Hedera was not paid for by Asili Trace’s account (${config.publisherAccountId ?? 'unknown'}), so someone else posted it.`;
  }
}

/** For example "Delivery recorded" for delivery.recorded. */
export const eventLabel = (type: string) => {
  if (type === 'compliance_check.recorded') return 'Deforestation risk check';
  const words = type.replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A time in Kenya, which is always UTC+3. */
export const kenyaTime = (iso: string) =>
  `${new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  }).format(new Date(iso))} (Kenya time)`;

/** A deforestation risk check's signed verdict, read from its event (SPEC section 7.6). */
export interface ComplianceRecord {
  readonly verdict: ComplianceVerdict;
  readonly signature: string;
  readonly publicKey: string;
  readonly label: string;
  /** Made up by the agent's mock mode, for testing. */
  readonly test: boolean;
}

export function complianceRecord(item: VerifiableEvent): ComplianceRecord | null {
  if (item.event.type !== 'compliance_check.recorded') return null;
  const data = (item.event.payload as { data?: Record<string, unknown> }).data ?? {};
  const verdict = complianceVerdictSchema.safeParse(data.verdict);
  if (
    !verdict.success ||
    typeof data.signature !== 'string' ||
    typeof data.publicKey !== 'string'
  ) {
    return null;
  }
  return {
    verdict: verdict.data,
    signature: data.signature,
    publicKey: data.publicKey,
    label: riskLevelLabels[verdict.data.risk_level],
    test: verdict.data.tool.endsWith('-mock'),
  };
}

/** Checks the agent's signature in the browser, with the public key in the record. */
export const signatureValid = (record: ComplianceRecord) =>
  verifyVerdictSignature(record.verdict, record.signature, record.publicKey);
