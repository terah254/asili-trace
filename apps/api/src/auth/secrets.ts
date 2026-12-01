import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '@asili-trace/shared';
import { hash, verify } from '@node-rs/argon2';

// Argon2id (the library's default algorithm) with OWASP's minimum settings: 19 MiB of memory,
// 2 passes and 1 thread. They're set here so a library update can't change them unnoticed.
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

/** Hashes a password or PIN. */
export function hashSecret(secret: string): Promise<string> {
  return hash(secret, ARGON2_OPTIONS);
}

let dummyHash: Promise<string> | undefined;

/**
 * Checks a password or PIN. Without a stored hash, it does the same work and returns false, so
 * response times don't show whether an account exists or is locked.
 */
export async function verifySecret(stored: string | null, secret: string): Promise<boolean> {
  dummyHash ??= hashSecret(randomToken());
  const matches = await verify(stored ?? (await dummyHash), secret);
  return stored !== null && matches;
}

/** 32 random bytes. This can't be guessed, so a plain SHA-256 hash is enough to store it. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function tokenMatches(token: string, storedHash: string): boolean {
  const actual = Buffer.from(sha256Hex(token), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
