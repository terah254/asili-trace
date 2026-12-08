import {
  buildMerkleTree,
  formatAnchorMessage,
  hashEvent,
  type EventPayload,
  type OriginSummary,
  type VerifiableEvent,
  type VerifiableLot,
} from '@asili-trace/shared';

// Made-up records, anchored the way the API does it, for the browser tests. Playwright serves them
// in place of our API and of Hedera's mirror node.

/** The account the test web server is told publishes our anchors (HEDERA_OPERATOR_ID). */
export const PUBLISHER = '0.0.1001';
export const MIRROR = 'https://testnet.mirrornode.hedera.com';
export const TOPIC = '0.0.2002';
export const SEQUENCE = 7;
export const LOT_CODE = 'L-7K3M9Q2X';

const org = '01939c5e-7a00-7000-8000-0000000000c0';
const lotId = '01939c5e-7a00-7000-8000-0000000000f0';
const batchId = '01939c5e-7a00-7000-8000-0000000000b0';

const payloads: EventPayload[] = [1, 2, 3].map((n) => ({
  v: 1,
  id: `01939c5e-7a00-7000-8000-00000000000${n}`,
  type: n < 3 ? 'delivery.recorded' : 'lot.inputs_added',
  at: `2026-12-04T07:0${n}:00.000Z`,
  org,
  entity:
    n < 3
      ? { type: 'delivery', id: `01939c5e-7a00-7000-8000-0000000000d${n}` }
      : { type: 'lot', id: lotId },
  actor: { user: '01939c5e-7a00-7000-8000-0000000000e0', device: null },
  data: n < 3 ? { weightKg: `${n}2.500`, grade: 'AA' } : { inputs: 2, weightKg: '35.000' },
}));
const tree = buildMerkleTree(payloads.map((payload) => hashEvent(payload).hash));

const anchorText = formatAnchorMessage({
  v: 1,
  batch: batchId,
  root: tree.root,
  n: payloads.length,
  from: payloads[0]!.at,
  to: payloads.at(-1)!.at,
});

/** What the mirror node returns for our message. */
export function mirrorMessage(change: { payer?: string; text?: string } = {}) {
  return {
    chunk_info: null,
    consensus_timestamp: '1796375061.123456789',
    message: Buffer.from(change.text ?? anchorText).toString('base64'),
    payer_account_id: change.payer ?? PUBLISHER,
    running_hash: 'cnVubmluZ19oYXNo',
    running_hash_version: 3,
    sequence_number: SEQUENCE,
    topic_id: TOPIC,
  };
}

/** What an honest API returns for event `index`. */
export function verifiable(index: number): VerifiableEvent {
  const payload = payloads[index]!;
  return {
    event: {
      id: payload.id,
      type: payload.type,
      at: payload.at,
      hash: hashEvent(payload).hash,
      payload,
    },
    anchor: {
      status: 'confirmed',
      batchId,
      root: tree.root,
      eventCount: payloads.length,
      from: payloads[0]!.at,
      to: payloads.at(-1)!.at,
      network: 'testnet',
      topicId: TOPIC,
      sequenceNumber: SEQUENCE,
      transactionId: `${PUBLISHER}@1796375058.000000000`,
      consensusTimestamp: '1796375061.123456789',
      leafIndex: index,
      proof: tree.proofs[index]!,
    },
  };
}

export const eventIds = payloads.map((payload) => payload.id);

/** The same answer with one byte of the payload changed: weight 12.500 becomes 92.500. */
export function tampered(index: number): VerifiableEvent {
  const honest = verifiable(index);
  const payload = structuredClone(honest.event.payload) as { data: { weightKg: string } };
  payload.data.weightKg = `9${payload.data.weightKg.slice(1)}`;
  return { ...honest, event: { ...honest.event, payload } };
}

/** A lot whose history has the three anchored events, and one that isn't anchored yet. */
export function lot(): VerifiableLot {
  const waiting: EventPayload = {
    ...payloads[2]!,
    id: '01939c5e-7a00-7000-8000-000000000004',
    type: 'lot.closed',
    at: '2026-12-04T07:10:00.000Z',
    data: {},
  };
  return {
    lot: { id: lotId, code: LOT_CODE, crop: 'coffee', productForm: 'cherry' },
    events: [
      verifiable(0),
      verifiable(1),
      verifiable(2),
      {
        event: {
          id: waiting.id,
          type: waiting.type,
          at: waiting.at,
          hash: hashEvent(waiting).hash,
          payload: waiting,
        },
        anchor: null,
      },
    ],
  };
}

export function origin(): OriginSummary {
  return {
    lot: { id: lotId, code: LOT_CODE, crop: 'coffee', productForm: 'cherry' },
    region: { counties: ['Nyeri'], cooperatives: ['Synthetic Farmers Cooperative'] },
    harvest: { from: '2026-12-04', to: '2026-12-04' },
    steps: [
      {
        at: '2026-12-04T09:00:00.000Z',
        step: 'dispatched',
        organisation: 'Synthetic Farmers Cooperative',
        to: 'Synthetic Mill',
      },
      { at: '2026-12-04T10:00:00.000Z', step: 'received', organisation: 'Synthetic Mill' },
    ],
    anchoring: { network: 'testnet', events: 4, confirmed: 3 },
  };
}

/**
 * A deforestation risk check that isn't anchored yet. Its verdict and signature are the test
 * vector in packages/shared/test/compliance.test.ts, signed by a test key.
 */
export function complianceEvent(riskLevel: 'low' | 'high' = 'low'): VerifiableEvent {
  const payload: EventPayload = {
    v: 1,
    id: '01939c5e-7a00-7000-8000-000000000005',
    type: 'compliance_check.recorded',
    at: '2026-12-08T09:00:01.000Z',
    org,
    entity: { type: 'compliance_check', id: '01939c5e-7a00-7000-8000-0000000000a5' },
    actor: { user: '01939c5e-7a00-7000-8000-0000000000e0', device: null },
    data: {
      plotId: '0190a0b0-0000-7000-8000-000000000001',
      source: 'whisp',
      // Changing the risk level after signing must make the signature fail.
      verdict: {
        plot_id: '0190a0b0-0000-7000-8000-000000000001',
        tool: 'whisp-mock',
        tool_version: '1',
        risk_level: riskLevel,
        checked_at: '2026-12-08T09:00:00.000Z',
        input_geometry_hash: 'ca7b2732ccbd237a244184a39d94551976be225b121f3d008a191e015a604af0',
      },
      verdictHash: 'c706072bf24e4fca53f468613765e5c18f2095a83423ef3443230de37f42dafb',
      signature:
        'uN8ULn4U7wP5KDxf729NVrVCtPKEyV/R0bNyIP47CDJKBMM/otOIDppYd8MbuluXBUYYlBGxyIMfV4MUlX23AA==',
      publicKey: 'A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=',
    },
  };
  return {
    event: {
      id: payload.id,
      type: payload.type,
      at: payload.at,
      hash: hashEvent(payload).hash,
      payload,
    },
    anchor: null,
  };
}
