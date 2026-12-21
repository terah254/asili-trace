import type { UserRole } from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf, cooperativeOf, sourceOf } from '../auth/access.js';
import {
  checkView,
  runComplianceChecks,
  selectExportPlots,
  type ExportPlot,
} from '../compliance.js';
import type { AppContext } from '../context.js';
import { ApiError, notFound } from '../errors.js';
import {
  buildEudrExport,
  buildEvidencePack,
  contributingPlots,
  exportFileName,
  requireCompleteExport,
  requireCoordinateAccess,
} from '../evidence.js';
import { findLot } from '../lots.js';
import { COOP_READERS, HEAVY_RATE_LIMIT, idParam } from './common.js';

// Deforestation risk checks (SPEC section 7.6), the EUDR GeoJSON export and the evidence pack
// (SPEC section 7.7). Everything here shows or uses plots' exact locations.

/** Who can see a lot's plot locations. See requireCoordinateAccess for the exact rule. */
const EXPORTERS = ['coop_manager', 'auditor', 'admin'] as const satisfies readonly UserRole[];
/** Admins can't record anything, so they can't run checks either. */
const CHECKERS = ['coop_manager', 'auditor'] as const satisfies readonly UserRole[];

/** The most plots one request checks. Ask again for the rest. */
const MAX_PLOTS_PER_REQUEST = 200;

const lotCheckSchema = z
  .strictObject({ recheck: z.boolean().default(false) })
  .default({ recheck: false });

export function registerComplianceRoutes(
  app: FastifyInstance,
  { config, db, complianceAgent }: AppContext,
): void {
  function agentOrFail() {
    if (!complianceAgent) {
      throw new ApiError(
        503,
        'compliance_not_configured',
        'The compliance agent is not set up: ML_URL is empty',
      );
    }
    return complianceAgent;
  }

  async function check(request: FastifyRequest, plots: readonly ExportPlot[]) {
    const agent = agentOrFail();
    const actor = actorOf(request);
    const source = { ...sourceOf(request), userId: actor.userId };
    const { checks, notRun } = await runComplianceChecks(db, agent, source, plots, request.log);
    return { checks: checks.map(checkView), notRun };
  }

  /** Checks one plot. Only its cooperative's manager can. */
  app.post(
    '/plots/:id/compliance-checks',
    { config: { access: ['coop_manager'], rateLimit: HEAVY_RATE_LIMIT } },
    async (request, reply) => {
      const cooperativeId = cooperativeOf(actorOf(request));
      const [plot] = await selectExportPlots(db, [idParam(request)]);
      if (!plot || plot.cooperativeId !== cooperativeId) throw notFound();
      return reply.code(201).send(await check(request, [plot]));
    },
  );

  app.get('/plots/:id/compliance-checks', { config: { access: COOP_READERS } }, async (request) => {
    const actor = actorOf(request);
    const plot = await db.plot.findFirst({
      where: {
        id: idParam(request),
        ...(actor.role === 'admin' ? {} : { farmer: { cooperativeId: cooperativeOf(actor) } }),
      },
    });
    if (!plot) throw notFound();
    const checks = await db.complianceCheck.findMany({
      where: { plotId: plot.id },
      orderBy: [{ checkedAt: 'asc' }, { id: 'asc' }],
    });
    return { items: checks.map(checkView) };
  });

  /**
   * Checks the plots a lot came from that haven't been checked yet, or all of them with
   * `recheck`. Returns how many are left, if there were more than one request checks.
   */
  app.post(
    '/lots/:id/compliance-checks',
    { config: { access: CHECKERS, rateLimit: HEAVY_RATE_LIMIT } },
    async (request, reply) => {
      const actor = actorOf(request);
      const { recheck } = lotCheckSchema.parse(request.body ?? undefined);
      const lot = await findLot(db, actor, idParam(request));
      const { plots } = await contributingPlots(db, lot.id);
      requireCoordinateAccess(actor, plots);
      agentOrFail();

      const checked = recheck
        ? new Set<string>()
        : new Set(
            (
              await db.complianceCheck.findMany({
                where: { plotId: { in: plots.map((plot) => plot.id) } },
                select: { plotId: true },
                distinct: ['plotId'],
              })
            ).map(({ plotId }) => plotId),
          );
      const due = plots.filter((plot) => !checked.has(plot.id));
      const result = await check(request, due.slice(0, MAX_PLOTS_PER_REQUEST));
      return reply
        .code(201)
        .send({ ...result, remaining: Math.max(0, due.length - MAX_PLOTS_PER_REQUEST) });
    },
  );

  /** The EUDR GeoJSON file for a lot. Refused if it would leave any plot out. */
  app.get(
    '/lots/:id/eudr-geojson',
    { config: { access: EXPORTERS, rateLimit: HEAVY_RATE_LIMIT } },
    async (request, reply) => {
      const actor = actorOf(request);
      const lot = await findLot(db, actor, idParam(request));
      const { plots } = await contributingPlots(db, lot.id);
      requireCoordinateAccess(actor, plots);
      const result = buildEudrExport(plots);
      requireCompleteExport(result);
      return reply
        .type('application/geo+json')
        .header(
          'content-disposition',
          `attachment; filename="${exportFileName(lot, 'eudr.geojson')}"`,
        )
        .send(result.text);
    },
  );

  /** The evidence pack (ZIP). Made even if some plots can't be exported, and then says so. */
  app.get(
    '/lots/:id/evidence-pack',
    { config: { access: EXPORTERS, rateLimit: HEAVY_RATE_LIMIT } },
    async (request, reply) => {
      const actor = actorOf(request);
      const lot = await findLot(db, actor, idParam(request));
      const { plots } = await contributingPlots(db, lot.id);
      requireCoordinateAccess(actor, plots);
      if (plots.length === 0) {
        throw new ApiError(
          422,
          'no_plots',
          'No deliveries, and so no plots, have gone into this lot',
        );
      }
      const zip = await buildEvidencePack(db, config, lot);
      return reply
        .type('application/zip')
        .header(
          'content-disposition',
          `attachment; filename="${exportFileName(lot, 'evidence-pack.zip')}"`,
        )
        .send(Buffer.from(zip));
    },
  );
}
