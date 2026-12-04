import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildMerkleTree,
  merkleLeaf,
  merkleNode,
  proofSides,
  rootFromProof,
  verifyMerkleProof,
  type ProofStep,
} from '../src/index.js';
import vectorFile from './fixtures/merkle-vectors.json' with { type: 'json' };

interface Vector {
  eventHashes: string[];
  root: string;
  proofs: ProofStep[][];
}
const vectors = vectorFile.vectors as Vector[];

const sha256 = (...parts: (Buffer | number[])[]) =>
  createHash('sha256')
    .update(Buffer.concat(parts.map((part) => Buffer.from(part))))
    .digest('hex');

const eventHash = (index: number) => sha256(Buffer.from(`asili-trace test event ${index}`));
const hashes = (count: number) => Array.from({ length: count }, (_, index) => eventHash(index));

describe('Merkle leaves and nodes', () => {
  it('prefix leaves with 0x00 and nodes with 0x01, as in RFC 6962', () => {
    const [a, b] = [eventHash(0), eventHash(1)];
    expect(merkleLeaf(a)).toBe(sha256([0x00], Buffer.from(a, 'hex')));
    expect(merkleNode(a, b)).toBe(sha256([0x01], Buffer.from(a, 'hex'), Buffer.from(b, 'hex')));
    // So a leaf never equals a node made of the same bytes.
    expect(merkleLeaf(a)).not.toBe(sha256(Buffer.from(a, 'hex')));
  });

  it.each(['ABC', 'zz'.repeat(32), '00'.repeat(31), 'AB'.repeat(32)])(
    'reject %s, which is not a lowercase SHA-256 hash',
    (bad) => {
      expect(() => merkleLeaf(bad)).toThrow(TypeError);
    },
  );
});

describe('buildMerkleTree', () => {
  it.each(vectors.map((vector) => [vector.eventHashes.length, vector] as const))(
    'matches the independent Python vectors for %i events',
    (_count, vector) => {
      const tree = buildMerkleTree(vector.eventHashes);
      expect(tree.root).toBe(vector.root);
      expect(tree.proofs).toEqual(vector.proofs);
    },
  );

  it('promotes the last node of an odd level unchanged', () => {
    const [a, b, c] = hashes(3);
    const root = merkleNode(merkleNode(merkleLeaf(a!), merkleLeaf(b!)), merkleLeaf(c!));
    expect(buildMerkleTree([a!, b!, c!]).root).toBe(root);
  });

  it('uses the leaf itself as the root of a one-event tree', () => {
    const [only] = hashes(1);
    expect(buildMerkleTree([only!])).toEqual({ root: merkleLeaf(only!), proofs: [[]] });
  });

  it('refuses an empty batch', () => {
    expect(() => buildMerkleTree([])).toThrow(RangeError);
  });

  it('gives every leaf of larger trees a proof that leads to the root', () => {
    for (const count of [10, 31, 32, 33, 100, 257]) {
      const leaves = hashes(count);
      const tree = buildMerkleTree(leaves);
      leaves.forEach((hash, index) => {
        const proof = tree.proofs[index]!;
        expect(rootFromProof(hash, proof)).toBe(tree.root);
        expect(proof.map((step) => step.side)).toEqual(proofSides(index, count));
        expect(
          verifyMerkleProof({
            eventHash: hash,
            leafIndex: index,
            leafCount: count,
            proof,
            root: tree.root,
          }),
        ).toBe(true);
      });
    }
  });

  it('depends on the order of the events', () => {
    const [a, b] = hashes(2);
    expect(buildMerkleTree([a!, b!]).root).not.toBe(buildMerkleTree([b!, a!]).root);
  });
});

describe('verifyMerkleProof', () => {
  const leaves = hashes(5);
  const tree = buildMerkleTree(leaves);
  const valid = {
    eventHash: leaves[2]!,
    leafIndex: 2,
    leafCount: 5,
    proof: tree.proofs[2]!,
    root: tree.root,
  };

  it('accepts a correct proof', () => {
    expect(verifyMerkleProof(valid)).toBe(true);
  });

  it.each([
    ['another event hash', { eventHash: leaves[3]! }],
    ['a changed event hash', { eventHash: `${valid.eventHash.slice(0, 63)}0` }],
    ['a different root', { root: buildMerkleTree(hashes(6)).root }],
    ['the proof claimed for another position', { leafIndex: 3 }],
    // The size comes from the anchored message. Some sizes give the same shape for a leaf (5 and 6
    // do for leaf 2), but then the root still has to match.
    ['a tree of a size with a different shape', { leafCount: 4 }],
    ['an index outside the tree', { leafIndex: 5 }],
    ['a missing step', { proof: tree.proofs[2]!.slice(1) }],
    [
      'swapped sides',
      {
        proof: tree.proofs[2]!.map((step) => ({
          ...step,
          side: step.side === 'left' ? ('right' as const) : ('left' as const),
        })),
      },
    ],
    ['a step that is not a hash', { proof: [{ side: 'left' as const, hash: 'nope' }] }],
  ])('rejects %s', (_name, change) => {
    expect(verifyMerkleProof({ ...valid, ...change })).toBe(false);
  });

  it('rejects a leaf hash passed off as an event hash (second preimage)', () => {
    // A node one level up looks like a valid 32-byte value, but the 0x00 prefix makes it a
    // different leaf, so it can't stand in for the two events below it.
    const twoLeaves = hashes(2);
    const small = buildMerkleTree(twoLeaves);
    expect(
      verifyMerkleProof({
        eventHash: merkleLeaf(twoLeaves[0]!),
        leafIndex: 0,
        leafCount: 1,
        proof: [],
        root: small.root,
      }),
    ).toBe(false);
  });
});
