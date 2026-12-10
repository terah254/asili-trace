import { createPlotSchema } from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { actorOf, sourceOf, type Actor } from '../auth/access.js';
import type { AppContext } from '../context.js';
import { notFound } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { runOnce } from '../idempotency.js';
import { createPlot, selectPlots } from '../plots.js';
import { COOP_READERS, COOP_STAFF, idParam, pageQuery } from './common.js';
import { farmerScope, findFarmer } from './farmers.js';

/**
 * Exact coordinates can only be seen here by the farmer's cooperative and admins. Auditors see the
 * locations of plots in lots shared with them through the EUDR export (routes/compliance.ts).
 */
function plotScope(actor: Actor): Prisma.Sql {
  const { cooperativeId } = farmerScope(actor);
  return cooperativeId === undefined
    ? Prisma.sql`TRUE`
    : Prisma.sql`f."cooperative_id" = ${cooperativeId}::uuid`;
}

export function registerPlotRoutes(app: FastifyInstance, { db, privacy }: AppContext): void {
  const readOptions = { config: { access: COOP_READERS } };

  app.post('/farmers/:id/plots', { config: { access: COOP_STAFF } }, async (request, reply) => {
    const actor = actorOf(request);
    const body = createPlotSchema.parse(request.body);
    const plot = await db.$transaction(async (tx) => {
      const operation = 'POST /farmers/:id/plots';
      const { entityId } = await runOnce(tx, request, reply, operation, async () => {
        const farmer = await findFarmer(tx, actor, idParam(request));
        return (await createPlot(tx, privacy, actor, sourceOf(request), farmer, body)).id;
      });
      const [saved] = await selectPlots(
        tx,
        Prisma.sql`p."id" = ${entityId}::uuid AND ${plotScope(actor)}`,
      );
      if (!saved) throw notFound();
      return saved;
    });
    return reply.code(201).send(plot);
  });

  /**
   * A cooperative's plots without their exact locations, for choosing a plot when recording a
   * delivery. The field app stores this list offline.
   */
  app.get('/plots', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const plots = await db.plot.findMany({
      where: { ...where, farmer: farmerScope(actorOf(request)) },
      ...page,
      select: {
        id: true,
        farmerId: true,
        crop: true,
        areaHa: true,
        captureMethod: true,
        status: true,
        createdAt: true,
      },
    });
    return { items: plots.map((plot) => ({ ...plot, areaHa: plot.areaHa?.toFixed(4) ?? null })) };
  });

  /**
   * The cooperative's plots with their shapes, for the dashboard map, at most 5,000. Exact
   * locations, so only for the cooperative and admins, like every plot endpoint here.
   */
  app.get('/plots/map', readOptions, async (request) => {
    const plots = await db.$queryRaw<
      { id: string; crop: string; status: string; areaHa: string | null; geometry: unknown }[]
    >`
      SELECT p."id", p."crop"::text AS "crop", p."status"::text AS "status",
        p."area_ha"::text AS "areaHa", ST_AsGeoJSON(p."geometry", 6)::jsonb AS "geometry"
      FROM "plot" p JOIN "farmer" f ON f."id" = p."farmer_id"
      WHERE ${plotScope(actorOf(request))}
      ORDER BY p."id"
      LIMIT 5000`;
    return { items: plots };
  });

  app.get('/farmers/:id/plots', readOptions, async (request) => {
    const actor = actorOf(request);
    const farmer = await findFarmer(db, actor, idParam(request));
    const items = await selectPlots(
      db,
      Prisma.sql`p."farmer_id" = ${farmer.id}::uuid AND ${plotScope(actor)}`,
    );
    return { items };
  });

  app.get('/plots/:id', readOptions, async (request) => {
    const id = idParam(request);
    const [plot] = await selectPlots(
      db,
      Prisma.sql`p."id" = ${id}::uuid AND ${plotScope(actorOf(request))}`,
    );
    if (!plot) throw notFound();
    return plot;
  });
}
