import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  canonicalJson,
  geometryCommitment,
  verdictHash,
  type ComplianceVerdict,
  type JsonValue,
  type RiskLevel,
} from '@asili-trace/shared';
import type { AgentPlot, AgentResponse, ComplianceAgent } from '../../src/compliance.js';

type Result = AgentResponse['results'][number];
type Checked = Extract<Result, { status: 'checked' }>;

/**
 * Stands in for the ML service's agent in mock mode: it signs real Ed25519 verdicts, so the API's
 * checks run for real. services/ml/tests/test_compliance.py tests the real agent.
 */
export class FakeComplianceAgent implements ComplianceAgent {
  private readonly keys = generateKeyPairSync('ed25519');
  /** The raw 32-byte public key, base64: the end of its SPKI encoding. */
  readonly publicKey = this.keys.publicKey
    .export({ type: 'spki', format: 'der' })
    .subarray(-32)
    .toString('base64');

  readonly calls: AgentPlot[][] = [];
  risk: (plotId: string) => RiskLevel = () => 'low';
  notRun = new Map<string, string>();
  /** Changes a result after it's signed, to test that the API notices. */
  tamper: ((result: Checked) => void) | null = null;
  unreachable = false;

  async check(plots: readonly AgentPlot[]): Promise<AgentResponse> {
    this.calls.push([...plots]);
    if (this.unreachable) throw new TypeError('fetch failed');
    const results = plots.map((plot): Result => {
      const reason = this.notRun.get(plot.plotId);
      if (reason) return { plotId: plot.plotId, status: 'not_run', reason };
      const riskLevel = this.risk(plot.plotId);
      const salt = randomBytes(16).toString('hex');
      const verdict: ComplianceVerdict = {
        plot_id: plot.plotId,
        tool: 'whisp-mock',
        tool_version: '1',
        risk_level: riskLevel,
        checked_at: new Date().toISOString(),
        input_geometry_hash: geometryCommitment(plot.geometry as unknown as JsonValue, salt),
      };
      const signature = sign(null, Buffer.from(canonicalJson(verdict)), this.keys.privateKey);
      const result: Checked = {
        plotId: plot.plotId,
        status: 'checked',
        riskLevel,
        tool: 'whisp-mock',
        toolVersion: '1',
        result: { mock: true, risk_pcrop: riskLevel, Centroid_lat: 0.1 },
        salt,
        verdict,
        verdictHash: verdictHash(verdict),
        signature: signature.toString('base64'),
      };
      this.tamper?.(result);
      return result;
    });
    return { mode: 'mock', publicKey: this.publicKey, results };
  }
}
