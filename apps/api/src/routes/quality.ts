import { recordQualityTestSchema } from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf, sourceOf } from '../auth/access.js';
import type { AppContext } from '../context.js';
import { notFound } from '../errors.js';
import { runOnce } from '../idempotency.js';
import { findLot, LOT_MANAGERS, LOT_READERS } from '../lots.js';
import {
  qualityTestResponse,
  qualityTestsOf,
  recordQualityTest,
  type TestedEntity,
} from '../quality.js';
import { COOP_READERS, COOP_STAFF, idParam } from './common.js';

// Quality tests on deliveries and lots (SPEC section 5). See quality.ts for the maturity rule.

export function registerQualityRoutes(app: FastifyInstance, { db }: AppContext): void {
  /** Records a test, once per Idempotency-Key, and returns it. */
  function recordOn(type: TestedEntity['type'], operation: string) {
    return async (request: FastifyRequest, reply: Parameters<typeof runOnce>[2]) => {
      const actor = actorOf(request);
      const body = recordQualityTestSchema.parse(request.body);
      const entity = { type, id: idParam(request) } as const;
      const test = await db.$transaction(async (tx) => {
        const { entityId } = await runOnce(tx, request, reply, operation, async () => {
          return (await recordQualityTest(tx, actor, sourceOf(request), entity, body)).id;
        });
        return tx.qualityTest.findUniqueOrThrow({ where: { id: entityId } });
      });
      return reply.code(201).send(qualityTestResponse(test));
    };
  }

  app.post(
    '/deliveries/:id/quality-tests',
    { config: { access: COOP_STAFF } },
    recordOn('delivery', 'POST /deliveries/:id/quality-tests'),
  );
  app.post(
    '/lots/:id/quality-tests',
    { config: { access: LOT_MANAGERS } },
    recordOn('lot', 'POST /lots/:id/quality-tests'),
  );

  app.get(
    '/deliveries/:id/quality-tests',
    { config: { access: COOP_READERS } },
    async (request) => {
      const actor = actorOf(request);
      const id = idParam(request);
      // The cooperative's own deliveries. Admins can read every cooperative's.
      const delivery = await db.delivery.findFirst({
        where: {
          id,
          ...(actor.role === 'admin'
            ? {}
            : { farmer: { cooperativeId: actor.organisationId ?? '' } }),
        },
        select: { id: true },
      });
      if (!delivery) throw notFound();
      const tests = await qualityTestsOf(db, { type: 'delivery', id });
      return { items: tests.map(qualityTestResponse) };
    },
  );

  app.get('/lots/:id/quality-tests', { config: { access: LOT_READERS } }, async (request) => {
    const lot = await findLot(db, actorOf(request), idParam(request));
    const tests = await qualityTestsOf(db, { type: 'lot', id: lot.id });
    return { items: tests.map(qualityTestResponse) };
  });
}
