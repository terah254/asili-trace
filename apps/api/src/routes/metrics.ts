import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf, cooperativeOf } from '../auth/access.js';
import type { AppContext } from '../context.js';
import { computeMetrics, metricsCsv } from '../metrics.js';
import { HEAVY_RATE_LIMIT } from './common.js';

// The metrics page (SPEC section 7.11). Managers see their own organisation's numbers. Admins see
// the whole platform's, or one organisation's with ?organisationId=.

const ACCESS = ['coop_manager', 'processor', 'exporter', 'admin'] as const;
const querySchema = z.strictObject({ organisationId: z.uuid().optional() });

export function registerMetricsRoutes(app: FastifyInstance, { db }: AppContext): void {
  function scopeOf(request: FastifyRequest): string | null {
    const actor = actorOf(request);
    const { organisationId } = querySchema.parse(request.query);
    return actor.role === 'admin' ? (organisationId ?? null) : cooperativeOf(actor);
  }

  app.get('/metrics', { config: { access: ACCESS } }, async (request) =>
    computeMetrics(db, scopeOf(request)),
  );

  app.get(
    '/metrics.csv',
    { config: { access: ACCESS, rateLimit: HEAVY_RATE_LIMIT } },
    async (request, reply) => {
      const metrics = await computeMetrics(db, scopeOf(request));
      const day = metrics.generatedAt.slice(0, 10);
      return reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="asili-trace-metrics-${day}.csv"`)
        .send(metricsCsv(metrics));
    },
  );
}
