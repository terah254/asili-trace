import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

// Merkle trees for anchoring batches of events (SPEC section 7.2). The API builds them and the
// browser verifier walks their proofs, so both use this one implementation.
//
// Leaves and nodes are hashed with different prefixes, as in RFC 6962, so a leaf can't be passed
// off as a node (a second-preimage attack). Unlike RFC 6962, the tree is built level by level, and
// when a level has an odd number of nodes, the last one is promoted to the next level unchanged.

const LEAF_PREFIX = 0x00;
const NODE_PREFIX = 0x01;
const HASH_HEX = /^[0-9a-f]{64}$/;

/** Which side of the path the sibling hash is on. */
export type ProofSide = 'left' | 'right';

export interface ProofStep {
  readonly side: ProofSide;
  /** The sibling's hash, as lowercase hex. */
  readonly hash: string;
}

export interface MerkleTree {
  /** Lowercase hex. */
  readonly root: string;
  /** One proof per leaf, in leaf order. */
  readonly proofs: readonly (readonly ProofStep[])[];
}

function hashBytes(hex: string, what: string): Uint8Array {
  if (!HASH_HEX.test(hex)) throw new TypeError(`${what} must be 64 lowercase hex characters`);
  return hexToBytes(hex);
}

function prefixed(prefix: number, ...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(1 + parts.reduce((total, part) => total + part.length, 0));
  bytes[0] = prefix;
  let offset = 1;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return sha256(bytes);
}

/** SHA-256(0x00 || event hash bytes), as lowercase hex. */
export function merkleLeaf(eventHash: string): string {
  return bytesToHex(prefixed(LEAF_PREFIX, hashBytes(eventHash, 'Event hash')));
}

/** SHA-256(0x01 || left || right), as lowercase hex. */
export function merkleNode(left: string, right: string): string {
  return bytesToHex(
    prefixed(NODE_PREFIX, hashBytes(left, 'Left hash'), hashBytes(right, 'Right hash')),
  );
}

/** Builds the tree over event hashes, in the given order, and returns its root and every proof. */
export function buildMerkleTree(eventHashes: readonly string[]): MerkleTree {
  if (eventHashes.length === 0) throw new RangeError('A Merkle tree needs at least one event');
  let level = eventHashes.map(merkleLeaf);
  // positions[i] is where leaf i's path is on the current level.
  const positions = eventHashes.map((_, index) => index);
  const proofs: ProofStep[][] = eventHashes.map(() => []);

  while (level.length > 1) {
    const next: string[] = [];
    for (let index = 0; index + 1 < level.length; index += 2) {
      next.push(merkleNode(level[index] as string, level[index + 1] as string));
    }
    if (level.length % 2 === 1) next.push(level[level.length - 1] as string);

    positions.forEach((position, leaf) => {
      const proof = proofs[leaf] as ProofStep[];
      if (position % 2 === 1) {
        proof.push({ side: 'left', hash: level[position - 1] as string });
      } else if (position + 1 < level.length) {
        proof.push({ side: 'right', hash: level[position + 1] as string });
      }
      // Otherwise this is the promoted last node, which has no sibling on this level.
      positions[leaf] = Math.floor(position / 2);
    });
    level = next;
  }
  return { root: level[0] as string, proofs };
}

/**
 * The sides a proof for this leaf must have, in a tree of this size. Checking them means a proof
 * can't be passed off as belonging to a different leaf, or to a tree of a different size.
 */
export function proofSides(leafIndex: number, leafCount: number): ProofSide[] {
  if (!Number.isSafeInteger(leafCount) || leafCount < 1) {
    throw new RangeError('The tree needs at least one leaf');
  }
  if (!Number.isSafeInteger(leafIndex) || leafIndex < 0 || leafIndex >= leafCount) {
    throw new RangeError('The leaf index is outside the tree');
  }
  const sides: ProofSide[] = [];
  let position = leafIndex;
  let size = leafCount;
  while (size > 1) {
    if (position % 2 === 1) sides.push('left');
    else if (position + 1 < size) sides.push('right');
    position = Math.floor(position / 2);
    size = Math.ceil(size / 2);
  }
  return sides;
}

/** Walks a proof from an event hash up to the root it leads to. */
export function rootFromProof(eventHash: string, proof: readonly ProofStep[]): string {
  return proof.reduce(
    (current, step) =>
      step.side === 'left' ? merkleNode(step.hash, current) : merkleNode(current, step.hash),
    merkleLeaf(eventHash),
  );
}

/**
 * True if the proof shows that the event hash is leaf `leafIndex` of the tree with this root and
 * size. It never throws for bad input. It returns false instead.
 */
export function verifyMerkleProof(input: {
  readonly eventHash: string;
  readonly leafIndex: number;
  readonly leafCount: number;
  readonly proof: readonly ProofStep[];
  readonly root: string;
}): boolean {
  try {
    const expected = proofSides(input.leafIndex, input.leafCount);
    const sidesMatch =
      input.proof.length === expected.length &&
      input.proof.every((step, index) => step.side === expected[index]);
    return sidesMatch && rootFromProof(input.eventHash, input.proof) === input.root;
  } catch {
    return false;
  }
}
