import {
  complianceVerdictSchema,
  EUDR_POINT_MAX_HA,
  eudrGeometryProblems,
  geometryCommitment,
  riskLevelLabels,
  riskLevels,
  toEudrGeometry,
  verdictHash,
  verifyVerdictSignature,
  type EudrGeometry,
  type JsonValue,
  type SourceGeometry,
} from '@asili-trace/shared';
import type { FastifyBaseLogger } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { recordChange, type ChangeSource } from './changes.js';
import type { Db, Tx } from './db.js';
import { errorCode } from './errors.js';
import { raiseFlags } from './flags.js';
import { Prisma, type ComplianceCheck } from './generated/prisma/client.js';

// The AI compliance agent (SPEC section 7.6). The ML service runs Whisp and signs a verdict for
// each plot. The API sends it the plots' geometries exactly as the EUDR GeoJSON export writes
// them, checks every verdict before saving it, and records it as an event so it gets anchored.

/** Plots sent to the agent at once. Whisp on Earth Engine can be slow. */
const BATCH_SIZE = 50;
const TIMEOUT_MS = 5 * 60_000;

const hex = (length: number) => z.string().regex(new RegExp(`^[0-9a-f]{${length}}$`));

const checkedSchema = z.object({
  plotId: z.uuid(),
  status: z.literal('checked'),
  riskLevel: z.enum(riskLevels),
  tool: z.string().min(1).max(100),
  toolVersion: z.string().min(1).max(100),
  result: z.record(z.string(), z.json()),
  salt: hex(32),
  verdict: complianceVerdictSchema,
  verdictHash: hex(64),
  signature: z.string().max(200),
});

const notRunSchema = z.object({
  plotId: z.uuid(),
  status: z.literal('not_run'),
  reason: z.string().min(1).max(500),
});

const agentResponseSchema = z.object({
  mode: z.string().max(50),
  publicKey: z.string().max(100).nullable(),
  results: z.array(z.discriminatedUnion('status', [checkedSchema, notRunSchema])),
});

export type AgentResponse = z.infer<typeof agentResponseSchema>;

export interface AgentPlot {
  readonly plotId: string;
  readonly crop: string;
  readonly geometry: EudrGeometry;
}

export interface ComplianceAgent {
  check(plots: readonly AgentPlot[]): Promise<AgentResponse>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Calls the ML service's POST /compliance/check. */
export function mlComplianceAgent(baseUrl: string, fetchImpl: Fetch = fetch): ComplianceAgent {
  const url = `${baseUrl.replace(/\/+$/, '')}/compliance/check`;
  return {
    async check(plots) {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ plots }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`The ML service returned HTTP ${response.status}`);
      const parsed = agentResponseSchema.safeParse(await response.json());
      if (!parsed.success) throw new Error('The ML service returned an unexpected answer');
      return parsed.data;
    },
  };
}

/** A plot with what the EUDR export and the agent need. */
export interface ExportPlot {
  id: string;
  farmerId: string;
  cooperativeId: string;
  crop: string;
  captureMethod: string;
  /** Empty for points. */
  areaHa: string | null;
  gpsAccuracyM: string | null;
  capturedAt: Date;
  status: string;
  /** Exact location, to 9 decimal places. */
  geometry: SourceGeometry;
  /** A point inside a polygon, for when rounding spoils it. Empty for points. */
  pointOnSurface: SourceGeometry | null;
}

/** Plots by ID, in ID order. The caller must check that the user may see them. */
export function selectExportPlots(db: Tx, ids: readonly string[]): Promise<ExportPlot[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return db.$queryRaw<ExportPlot[]>`
    SELECT
      p."id",
      p."farmer_id" AS "farmerId",
      f."cooperative_id" AS "cooperativeId",
      p."crop"::text AS "crop",
      p."capture_method"::text AS "captureMethod",
      p."area_ha"::text AS "areaHa",
      p."gps_accuracy_m"::text AS "gpsAccuracyM",
      p."captured_at" AS "capturedAt",
      p."status"::text AS "status",
      ST_AsGeoJSON(p."geometry", 9)::jsonb AS "geometry",
      CASE WHEN ST_GeometryType(p."geometry") = 'ST_Polygon'
        THEN ST_AsGeoJSON(ST_PointOnSurface(p."geometry"), 9)::jsonb END AS "pointOnSurface"
    FROM "plot" p
    JOIN "farmer" f ON f."id" = p."farmer_id"
    WHERE p."id" = ANY(${[...ids]}::uuid[])
    ORDER BY p."id"`;
}

export type ExportGeometry =
  | {
      readonly ok: true;
      readonly geometry: EudrGeometry;
      /** Set when a point stands in for a polygon. */
      readonly pointAreaHa: number | null;
      readonly note: string | null;
    }
  | { readonly ok: false; readonly problem: string };

/**
 * The plot's geometry as the EUDR GeoJSON export writes it (SPEC section 7.7): rounded to 6
 * decimal places, without holes. If rounding spoils a polygon of 4 ha or less, a point inside it
 * is used instead, with its area. A larger plot must stay a polygon, so it can't be exported.
 */
export function exportGeometry(plot: ExportPlot): ExportGeometry {
  const { geometry, holesDropped } = toEudrGeometry(plot.geometry);
  const problems = eudrGeometryProblems(geometry);
  if (problems.length === 0) {
    const note =
      holesDropped > 0
        ? `The EUDR system refuses holes, so the outer boundary was exported without its ${holesDropped === 1 ? 'hole' : `${holesDropped} holes`}. It covers more land than the plot.`
        : null;
    return { ok: true, geometry, pointAreaHa: null, note };
  }
  const areaHa = plot.areaHa === null ? null : Number(plot.areaHa);
  if (areaHa !== null && areaHa <= EUDR_POINT_MAX_HA && plot.pointOnSurface) {
    return {
      ok: true,
      geometry: toEudrGeometry(plot.pointOnSurface).geometry,
      pointAreaHa: areaHa,
      note: `Rounding to 6 decimal places spoiled the boundary (${problems[0] ?? ''}), so a point inside the plot was exported with its area.`,
    };
  }
  return {
    ok: false,
    problem: `The boundary can't be exported: ${problems.join('. ')}. Plots over ${EUDR_POINT_MAX_HA} ha must be polygons, so it needs mapping again.`,
  };
}

export interface NotRun {
  readonly plotId: string;
  readonly reason: string;
}

/** A check as the API returns it. The geometry and salt are left out: see the evidence pack. */
export function checkView(check: ComplianceCheck) {
  return {
    id: check.id,
    plotId: check.plotId,
    source: check.source,
    tool: check.tool,
    toolVersion: check.modelOrToolVersion,
    riskLevel: check.riskLevel,
    checkedAt: check.checkedAt.toISOString(),
    verdictHash: check.verdictHash,
    signature: check.signature,
    agentPublicKey: check.agentPublicKey,
    result: check.result,
  };
}

/** Problems with the agent's answer for a plot, or null if every part of it checks out. */
async function answerProblem(
  checked: z.infer<typeof checkedSchema>,
  sent: AgentPlot,
  publicKey: string | null,
): Promise<string | null> {
  const { verdict } = checked;
  if (verdict.plot_id !== sent.plotId) return 'the verdict is for another plot';
  if (
    verdict.tool !== checked.tool ||
    verdict.tool_version !== checked.toolVersion ||
    verdict.risk_level !== checked.riskLevel
  ) {
    return 'the verdict differs from the result';
  }
  if (
    geometryCommitment(sent.geometry as unknown as JsonValue, checked.salt) !==
    verdict.input_geometry_hash
  ) {
    return 'the verdict is for a different shape';
  }
  if (verdictHash(verdict) !== checked.verdictHash) return 'the verdict hash is wrong';
  if (!publicKey || !(await verifyVerdictSignature(verdict, checked.signature, publicKey))) {
    return 'the signature is not valid';
  }
  return null;
}

/**
 * Checks plots with the agent and saves each verified verdict with its event and any flag. Plots
 * that couldn't be checked are returned with the reason. Saves each plot on its own, so one bad
 * answer doesn't lose the others.
 */
export async function runComplianceChecks(
  db: Db,
  agent: ComplianceAgent,
  source: ChangeSource & { readonly userId: string },
  plots: readonly ExportPlot[],
  log: FastifyBaseLogger,
): Promise<{ checks: ComplianceCheck[]; notRun: NotRun[] }> {
  const checks: ComplianceCheck[] = [];
  const notRun: NotRun[] = [];
  const ready: { plot: ExportPlot; sent: AgentPlot }[] = [];
  for (const plot of plots) {
    const exported = exportGeometry(plot);
    if (exported.ok) {
      ready.push({ plot, sent: { plotId: plot.id, crop: plot.crop, geometry: exported.geometry } });
    } else {
      notRun.push({ plotId: plot.id, reason: exported.problem });
    }
  }

  for (let start = 0; start < ready.length; start += BATCH_SIZE) {
    const batch = ready.slice(start, start + BATCH_SIZE);
    let answer: AgentResponse;
    try {
      answer = await agent.check(batch.map(({ sent }) => sent));
    } catch (error) {
      log.warn({ error: errorCode(error) }, 'the compliance agent could not be reached');
      for (const { plot } of ready.slice(start)) {
        notRun.push({ plotId: plot.id, reason: 'The compliance agent could not be reached.' });
      }
      break;
    }

    const answers = new Map(answer.results.map((result) => [result.plotId, result]));
    for (const { plot, sent } of batch) {
      const result = answers.get(plot.id);
      if (!result) {
        notRun.push({ plotId: plot.id, reason: 'The compliance agent gave no answer for it.' });
      } else if (result.status === 'not_run') {
        notRun.push({ plotId: plot.id, reason: result.reason });
      } else {
        const problem = await answerProblem(result, sent, answer.publicKey);
        if (problem) {
          log.warn({ plotId: plot.id, problem }, 'a compliance verdict did not check out');
          notRun.push({
            plotId: plot.id,
            reason: `The agent's answer was refused: ${problem}.`,
          });
        } else {
          checks.push(await saveCheck(db, source, plot, sent, result, answer.publicKey ?? ''));
        }
      }
    }
  }
  return { checks, notRun };
}

async function saveCheck(
  db: Db,
  source: ChangeSource & { readonly userId: string },
  plot: ExportPlot,
  sent: AgentPlot,
  checked: z.infer<typeof checkedSchema>,
  publicKey: string,
): Promise<ComplianceCheck> {
  const { verdict } = checked;
  return db.$transaction(async (tx) => {
    const check = await tx.complianceCheck.create({
      data: {
        id: uuidv7(),
        plotId: plot.id,
        source: 'whisp',
        tool: checked.tool,
        modelOrToolVersion: checked.toolVersion,
        result: checked.result as Prisma.InputJsonObject,
        riskLevel: checked.riskLevel,
        checkedAt: new Date(verdict.checked_at),
        inputGeometry: sent.geometry as unknown as Prisma.InputJsonObject,
        inputGeometrySalt: checked.salt,
        inputGeometryHash: verdict.input_geometry_hash,
        verdictHash: checked.verdictHash,
        signature: checked.signature,
        agentPublicKey: publicKey,
        requestedById: source.userId,
      },
    });
    // The verdict's geometry hash is salted, and the salt isn't in the event, so the public event
    // gives nothing away about where the plot is. The tool's full result stays in the database.
    await recordChange(tx, source, {
      action: 'compliance_check.recorded',
      entity: { type: 'compliance_check', id: check.id },
      organisationId: plot.cooperativeId,
      after: {
        plotId: plot.id,
        source: 'whisp',
        verdict,
        verdictHash: checked.verdictHash,
        signature: checked.signature,
        publicKey,
      },
    });
    if (checked.riskLevel !== 'low') {
      const label = riskLevelLabels[checked.riskLevel].toLowerCase();
      await raiseFlags(tx, source, { type: 'plot', id: plot.id }, plot.cooperativeId, [
        {
          rule: 'deforestation_risk',
          severity: checked.riskLevel === 'high' ? 'high' : 'medium',
          message: `The deforestation risk check (${checked.tool} ${checked.toolVersion}) says: ${label}. Check the plot before its crop is exported. This is a risk assessment, not a decision.`,
        },
      ]);
    }
    return check;
  });
}

/** Each plot's most recent check. */
export async function latestChecks(
  db: Tx,
  plotIds: readonly string[],
): Promise<Map<string, ComplianceCheck>> {
  const checks = await db.complianceCheck.findMany({
    where: { plotId: { in: [...plotIds] } },
    orderBy: [{ checkedAt: 'asc' }, { id: 'asc' }],
  });
  return new Map(checks.map((check) => [check.plotId, check]));
}
