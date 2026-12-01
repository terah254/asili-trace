import { createOrganisationSchema } from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { sourceOf } from '../auth/access.js';
import { recordChange } from '../changes.js';
import type { AppContext } from '../context.js';
import { pageQuery } from './common.js';

export function registerOrganisationRoutes(app: FastifyInstance, { db }: AppContext): void {
  app.post('/organisations', { config: { access: ['admin'] } }, async (request, reply) => {
    const body = createOrganisationSchema.parse(request.body);

    const organisation = await db.$transaction(async (tx) => {
      const created = await tx.organisation.create({ data: { id: uuidv7(), ...body } });
      await recordChange(tx, sourceOf(request), {
        action: 'organisation.created',
        entity: { type: 'organisation', id: created.id },
        organisationId: created.id,
        after: { ...body },
      });
      return created;
    });
    return reply.code(201).send(organisation);
  });

  app.get('/organisations', { config: { access: ['admin'] } }, async (request) => {
    const { where, page } = pageQuery(request);
    return { items: await db.organisation.findMany({ where, ...page }) };
  });
}
