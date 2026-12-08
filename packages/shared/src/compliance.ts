import { z } from 'zod';
import { canonicalJson, hashCanonicalJson, type JsonValue } from './canonical.js';

// Signed verdicts from the compliance agent in services/ml (SPEC section 7.6). The agent signs
// the RFC 8785 form of the verdict with Ed25519. services/ml/tests/test_compliance.py has the
// same test vector as this package's tests, so both sides must produce the same bytes.

export const riskLevels = ['low', 'more_info_needed', 'high'] as const;
export type RiskLevel = (typeof riskLevels)[number];

/** Shown wherever a risk level is shown (SPEC section 7.6). */
export const COMPLIANCE_DISCLAIMER =
  'This is a deforestation risk assessment by an automated tool. It is one input to due ' +
  'diligence, not a statement that anything is EUDR compliant. The importer remains ' +
  'responsible for its own due diligence.';

export const riskLevelLabels: Record<RiskLevel, string> = {
  low: 'Low risk',
  more_info_needed: 'More information needed',
  high: 'High risk',
};

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** What the agent signs. Field names are as SPEC section 7.6 gives them. */
export const complianceVerdictSchema = z.strictObject({
  plot_id: z.uuid(),
  tool: z.string().min(1).max(100),
  tool_version: z.string().min(1).max(100),
  risk_level: z.enum(riskLevels),
  checked_at: z.iso.datetime({ precision: 3 }),
  input_geometry_hash: hex64,
});
export type ComplianceVerdict = z.infer<typeof complianceVerdictSchema>;

/** SHA-256 of the verdict's canonical JSON, as lowercase hex. */
export function verdictHash(verdict: ComplianceVerdict): string {
  return hashCanonicalJson(verdict);
}

/**
 * The verdict's `input_geometry_hash`: SHA-256 of the canonical JSON of the checked geometry and a
 * random salt. Anyone with the geometry and the salt can check it. Without the salt, nobody can
 * test guesses of a plot's location against it, which matters because verdicts are in public
 * events.
 */
export function geometryCommitment(geometry: JsonValue, salt: string): string {
  return hashCanonicalJson({ geometry, salt });
}

interface Ed25519Subtle {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: 'Ed25519' },
    extractable: boolean,
    keyUsages: readonly 'verify'[],
  ): Promise<unknown>;
  verify(
    algorithm: { name: 'Ed25519' },
    key: unknown,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
}

/** Browsers and Node.js both have these. See the note in hedera.ts. */
const platform = globalThis as unknown as {
  atob(data: string): string;
  crypto: { subtle: Ed25519Subtle };
  TextEncoder: new () => { encode(text: string): Uint8Array };
};

function base64Bytes(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(platform.atob(value), (char: string) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * True if `signature` (base64) is a valid Ed25519 signature of the verdict's canonical JSON by
 * `publicKey` (the raw 32-byte key, base64). Works in browsers and Node.js.
 */
export async function verifyVerdictSignature(
  verdict: ComplianceVerdict,
  signature: string,
  publicKey: string,
): Promise<boolean> {
  const parsed = complianceVerdictSchema.safeParse(verdict);
  const signatureBytes = base64Bytes(signature);
  const keyBytes = base64Bytes(publicKey);
  if (!parsed.success || signatureBytes?.length !== 64 || keyBytes?.length !== 32) return false;
  try {
    const { subtle } = platform.crypto;
    const key = await subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, ['verify']);
    const data = new platform.TextEncoder().encode(canonicalVerdict(parsed.data));
    return await subtle.verify({ name: 'Ed25519' }, key, signatureBytes, data);
  } catch {
    return false;
  }
}

/** The exact text that is signed and hashed. */
export function canonicalVerdict(verdict: ComplianceVerdict): string {
  return canonicalJson(verdict);
}
