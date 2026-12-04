import { describe, expect, it } from 'vitest';
import {
  buildMerkleTree,
  formatAnchorMessage,
  hashEvent,
  verifyAnchoredEvent,
  type ClaimedAnchor,
  type ClaimedEvent,
  type EventPayload,
  type MirrorTopicMessage,
  type VerifierSettings,
} from '../src/index.js';

// A batch of three made-up events, anchored the way the API does it.
const payloads: EventPayload[] = [1, 2, 3].map((n) => ({
  v: 1,
  id: `01939c5e-7a00-7000-8000-00000000000${n}`,
  type: 'delivery.recorded',
  at: `2026-12-04T07:0${n}:00.000Z`,
  org: '01939c5e-7a00-7000-8000-0000000000c0',
  entity: { type: 'delivery', id: `01939c5e-7a00-7000-8000-0000000000d${n}` },
  actor: { user: '01939c5e-7a00-7000-8000-0000000000e0', device: null },
  data: { weightKg: `${n}2.500`, grade: 'AA' },
}));
const hashes = payloads.map((payload) => hashEvent(payload).hash);
const tree = buildMerkleTree(hashes);
const batchId = '01939c5e-7a00-7000-8000-0000000000b0';

const settings: VerifierSettings = { network: 'testnet', publisherAccountId: '0.0.1001' };
const mirrorMessage: MirrorTopicMessage = {
  consensusTimestamp: '1796375061.123456789',
  payerAccountId: '0.0.1001',
  sequenceNumber: 7,
  topicId: '0.0.2002',
  text: formatAnchorMessage({
    v: 1,
    batch: batchId,
    root: tree.root,
    n: 3,
    from: payloads[0]!.at,
    to: payloads[2]!.at,
  }),
};

/** What an honest API returns for event `index`. */
function claim(index: number): { event: ClaimedEvent; anchor: ClaimedAnchor } {
  return {
    event: {
      id: payloads[index]!.id,
      hash: hashes[index]!,
      payload: JSON.parse(JSON.stringify(payloads[index])),
    },
    anchor: {
      batchId,
      network: 'testnet',
      topicId: '0.0.2002',
      sequenceNumber: 7,
      leafIndex: index,
      proof: tree.proofs[index]!,
    },
  };
}

function verify(
  index: number,
  change: {
    event?: Partial<ClaimedEvent>;
    anchor?: Partial<ClaimedAnchor>;
    message?: MirrorTopicMessage | null;
    settings?: Partial<VerifierSettings>;
  } = {},
) {
  const honest = claim(index);
  return verifyAnchoredEvent({
    requestedId: payloads[index]!.id,
    event: { ...honest.event, ...change.event },
    anchor: { ...honest.anchor, ...change.anchor },
    message: change.message === undefined ? mirrorMessage : change.message,
    settings: { ...settings, ...change.settings },
  });
}

const failed = (result: ReturnType<typeof verify>) =>
  result.checks.filter((check) => !check.ok).map((check) => `${check.name}:${check.reason}`);

describe('verifyAnchoredEvent', () => {
  it('passes every check for an honest answer, and gives the consensus time', () => {
    for (const index of [0, 1, 2]) {
      const result = verify(index);
      expect(failed(result)).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.anchoredAt).toBe('2026-12-04T09:04:21.123Z');
    }
  });

  it('fails if one byte of the payload is changed (SPEC section 9, Milestone 4)', () => {
    const tampered = JSON.parse(JSON.stringify(payloads[1])) as { data: { weightKg: string } };
    tampered.data.weightKg = '92.500'; // was 22.500: one byte
    const result = verify(1, { event: { payload: tampered } });
    expect(result.ok).toBe(false);
    expect(failed(result)).toEqual(['contents:hash_mismatch', 'batch:not_in_batch']);
  });

  it('still fails if the API also changes the hash to match its changed payload', () => {
    const tampered = { ...payloads[1]!, data: { weightKg: '92.500', grade: 'AA' } };
    const result = verify(1, { event: { payload: tampered, hash: hashEvent(tampered).hash } });
    expect(failed(result)).toEqual(['batch:not_in_batch']);
  });

  it('fails if the API answers with a different event', () => {
    const other = claim(2);
    const result = verify(1, { event: other.event, anchor: other.anchor });
    // Its proof is valid, but for another record, so the batch check doesn't vouch for it.
    expect(failed(result)).toEqual(['contents:wrong_event', 'batch:not_in_batch']);
  });

  it('fails for a payload that is not a well-formed event', () => {
    expect(failed(verify(0, { event: { payload: { hello: 'world' } } }))).toEqual([
      'contents:invalid_payload',
      'batch:not_in_batch',
    ]);
  });

  it('fails if the proof belongs to another position', () => {
    expect(failed(verify(0, { anchor: { leafIndex: 1 } }))).toEqual(['batch:not_in_batch']);
  });

  it('fails if Hedera has no such message', () => {
    expect(failed(verify(0, { message: null }))).toEqual([
      'batch:not_in_batch',
      'hedera:not_found',
      'publisher:unknown_publisher',
    ]);
  });

  it('fails if the message is for another batch', () => {
    const text = mirrorMessage.text.replace(batchId, '01939c5e-7a00-7000-8000-0000000000b1');
    expect(failed(verify(0, { message: { ...mirrorMessage, text } }))).toEqual([
      'hedera:different_batch',
    ]);
  });

  it('fails if the message is not an anchor message', () => {
    expect(failed(verify(0, { message: { ...mirrorMessage, text: 'hello' } }))).toEqual([
      'batch:not_in_batch',
      'hedera:not_an_anchor',
    ]);
  });

  it('fails if the mirror node returned a different topic or sequence number', () => {
    expect(failed(verify(0, { message: { ...mirrorMessage, sequenceNumber: 8 } }))).toEqual([
      'hedera:not_found',
    ]);
    expect(failed(verify(0, { message: { ...mirrorMessage, topicId: '0.0.2003' } }))).toEqual([
      'hedera:not_found',
    ]);
  });

  it('fails if someone else paid for the message, such as a look-alike topic', () => {
    // An API that lies could point to a topic where an attacker posted their own root.
    expect(failed(verify(0, { message: { ...mirrorMessage, payerAccountId: '0.0.666' } }))).toEqual(
      ['publisher:unknown_publisher'],
    );
  });

  it('fails if the batch was anchored on another network', () => {
    expect(failed(verify(0, { anchor: { network: 'mainnet' } }))).toEqual(['hedera:wrong_network']);
  });
});
