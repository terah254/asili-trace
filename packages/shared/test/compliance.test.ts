import { describe, expect, it } from 'vitest';
import {
  canonicalVerdict,
  complianceVerdictSchema,
  geometryCommitment,
  verdictHash,
  verifyVerdictSignature,
  type ComplianceVerdict,
} from '../src/index.js';

// The same vector is in services/ml/tests/test_compliance.py: the Python agent signs, and this
// package checks. The key is bytes 0 to 31, so it's only for tests.
const PUBLIC_KEY = 'A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=';
const GEOMETRY = {
  type: 'Polygon',
  coordinates: [
    [
      [36.950001, -0.420001],
      [36.952001, -0.420001],
      [36.952001, -0.418001],
      [36.950001, -0.418001],
      [36.950001, -0.420001],
    ],
  ],
};
const SALT = '00112233445566778899aabbccddeeff';
const GEOMETRY_HASH = 'ca7b2732ccbd237a244184a39d94551976be225b121f3d008a191e015a604af0';
const VERDICT: ComplianceVerdict = {
  plot_id: '0190a0b0-0000-7000-8000-000000000001',
  tool: 'whisp-mock',
  tool_version: '1',
  risk_level: 'low',
  checked_at: '2026-12-08T09:00:00.000Z',
  input_geometry_hash: GEOMETRY_HASH,
};
const CANONICAL =
  '{"checked_at":"2026-12-08T09:00:00.000Z","input_geometry_hash":' +
  '"ca7b2732ccbd237a244184a39d94551976be225b121f3d008a191e015a604af0",' +
  '"plot_id":"0190a0b0-0000-7000-8000-000000000001","risk_level":"low",' +
  '"tool":"whisp-mock","tool_version":"1"}';
const HASH = 'c706072bf24e4fca53f468613765e5c18f2095a83423ef3443230de37f42dafb';
const SIGNATURE =
  'uN8ULn4U7wP5KDxf729NVrVCtPKEyV/R0bNyIP47CDJKBMM/otOIDppYd8MbuluXBUYYlBGxyIMfV4MUlX23AA==';

describe('compliance verdicts', () => {
  it('canonicalise and hash the same as the Python agent', () => {
    expect(geometryCommitment(GEOMETRY, SALT)).toBe(GEOMETRY_HASH);
    expect(canonicalVerdict(VERDICT)).toBe(CANONICAL);
    expect(verdictHash(VERDICT)).toBe(HASH);
  });

  it('verify with the public key', async () => {
    expect(await verifyVerdictSignature(VERDICT, SIGNATURE, PUBLIC_KEY)).toBe(true);
  });

  it('fail when any field, the signature or the key is changed', async () => {
    for (const changed of [
      { ...VERDICT, risk_level: 'high' as const },
      { ...VERDICT, plot_id: '0190a0b0-0000-7000-8000-000000000002' },
      { ...VERDICT, checked_at: '2026-12-08T09:00:00.001Z' },
      { ...VERDICT, input_geometry_hash: geometryCommitment(GEOMETRY, `${SALT.slice(0, -1)}0`) },
    ]) {
      expect(await verifyVerdictSignature(changed, SIGNATURE, PUBLIC_KEY)).toBe(false);
    }
    const flipped = `${SIGNATURE.slice(0, 10)}${SIGNATURE[10] === 'A' ? 'B' : 'A'}${SIGNATURE.slice(11)}`;
    expect(await verifyVerdictSignature(VERDICT, flipped, PUBLIC_KEY)).toBe(false);
    const otherKey = 'O2onvM62pC1io6jQKm8Nc2UyFXcd4kOmOsBIoYtZ2ik=';
    expect(await verifyVerdictSignature(VERDICT, SIGNATURE, otherKey)).toBe(false);
  });

  it('fail on malformed input instead of throwing', async () => {
    expect(await verifyVerdictSignature(VERDICT, 'not base64!', PUBLIC_KEY)).toBe(false);
    expect(await verifyVerdictSignature(VERDICT, SIGNATURE, 'c2hvcnQ=')).toBe(false);
    const extra = { ...VERDICT, extra: 'field' } as ComplianceVerdict;
    expect(await verifyVerdictSignature(extra, SIGNATURE, PUBLIC_KEY)).toBe(false);
  });

  it('only accept the spec’s fields and risk levels', () => {
    expect(complianceVerdictSchema.safeParse(VERDICT).success).toBe(true);
    expect(complianceVerdictSchema.safeParse({ ...VERDICT, risk_level: 'compliant' }).success).toBe(
      false,
    );
    expect(complianceVerdictSchema.safeParse({ ...VERDICT, checked_at: 'today' }).success).toBe(
      false,
    );
  });

  it('give a different geometry hash for a different salt or shape', () => {
    expect(geometryCommitment(GEOMETRY, 'ff'.repeat(16))).not.toBe(GEOMETRY_HASH);
    expect(geometryCommitment({ type: 'Point', coordinates: [36.95, -0.42] }, SALT)).not.toBe(
      GEOMETRY_HASH,
    );
  });
});
