import { createPlotSchema } from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { actorOf, sourceOf, type Actor } from '../auth/access.js';
import type { AppContext } from '../context.js';
import { notFound } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { createPlot, selectPlots } from '../plots.js';
import { COOP_READERS, COOP_STAFF, idParam } from './common.js';
import { farmerScope, findFarmer } from './farmers.js';

/**
 * Exact coordinates can only be seen by the farmer's cooperative and admins. Auditors and
 * importers get access when lots can be shared with them (Milestone 3 onwards).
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
      const farmer = await findFarmer(tx, actor, idParam(request));
      return createPlot(tx, privacy, actor, sourceOf(request), farmer, body);
    });
    return reply.code(201).send(plot);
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
