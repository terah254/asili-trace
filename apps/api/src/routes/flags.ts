import { canonicalJson, flagExplanationSchema, flagStatuses } from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { v5 as uuidv5 } from 'uuid';
import { z } from 'zod';
import { actorOf, sourceOf, type Actor } from '../auth/access.js';
import { recordChange } from '../changes.js';
import type { AppContext } from '../context.js';
import type { Tx } from '../db.js';
import { ApiError, forbidden, notFound, unprocessable } from '../errors.js';
import { LOT_MANAGERS, LOT_READERS } from '../lots.js';
import { isSettingKey, settingSchemas } from '../settings.js';
import { idParam } from './common.js';

const listSchema = z.strictObject({
  status: z.enum(flagStatuses).optional(),
  entityType: z.enum(['plot', 'farmer', 'delivery', 'lot', 'payment']).optional(),
  entityId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z.uuid().optional(),
});

/** Flags for the user's organisation. Admins see every organisation's. */
function flagScope(actor: Actor): { organisationId?: string } {
  if (actor.role === 'admin') return {};
  if (!actor.organisationId) throw forbidden();
  return { organisationId: actor.organisationId };
}

const flagFields = {
  id: true,
  organisationId: true,
  entityType: true,
  entityId: true,
  rule: true,
  severity: true,
  message: true,
  status: true,
  explanation: true,
  resolvedById: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Flags and their review (SPEC section 7.4). Explaining a flag is enough to unblock a lot. Both
 * steps are events, so they're anchored with everything else.
 */
export function registerFlagRoutes(app: FastifyInstance, { db, privacy }: AppContext): void {
  app.get('/flags', { config: { access: LOT_READERS } }, async (request) => {
    const { status, entityType, entityId, limit, after } = listSchema.parse(request.query);
    const items = await db.flag.findMany({
      where: {
        ...flagScope(actorOf(request)),
        ...(status ? { status } : {}),
        ...(entityType ? { entityType } : {}),
        ...(entityId ? { entityId } : {}),
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: flagFields,
    });
    return { items };
  });

  async function review(
    request: FastifyRequest,
    tx: Tx,
    action: 'flag.explained' | 'flag.resolved',
  ) {
    const actor = actorOf(request);
    const { explanation } = flagExplanationSchema.parse(request.body);
    const flag = await tx.flag.findFirst({
      where: { id: idParam(request), ...flagScope(actor) },
    });
    if (!flag) throw notFound();
    const status = action === 'flag.explained' ? 'explained' : 'resolved';
    if (flag.status === 'resolved' || (status === 'explained' && flag.status !== 'open')) {
      throw new ApiError(409, 'flag_already_reviewed', `This flag is already ${flag.status}`);
    }
    // Only the flag's own organisation can review it, under its own scope.
    const { count } = await tx.flag.updateMany({
      where: { id: flag.id, status: flag.status },
      data: { status, explanation, resolvedById: actor.userId },
    });
    if (count !== 1) throw new ApiError(409, 'flag_changed', 'This flag was changed meanwhile');

    const state = (value: string) => ({
      entity: { type: flag.entityType, id: flag.entityId },
      rule: flag.rule,
      severity: flag.severity,
      status: value,
    });
    await recordChange(tx, sourceOf(request), {
      action,
      entity: { type: 'flag', id: flag.id },
      organisationId: flag.organisationId,
      before: state(flag.status),
      // Free text can contain personal details, so the event only has its HMAC.
      after: { ...state(status), explanationHmac: privacy.hmac(explanation) },
    });
    return tx.flag.findUniqueOrThrow({ where: { id: flag.id }, select: flagFields });
  }

  const writeOptions = { config: { access: LOT_MANAGERS } };
  app.post('/flags/:id/explain', writeOptions, (request) =>
    db.$transaction((tx) => review(request, tx, 'flag.explained')),
  );
  app.post('/flags/:id/resolve', writeOptions, (request) =>
    db.$transaction((tx) => review(request, tx, 'flag.resolved')),
  );

  // --- Settings ------------------------------------------------------------------------------

  app.get('/config', { config: { access: LOT_READERS } }, async () => ({
    items: await db.config.findMany({ orderBy: { key: 'asc' } }),
  }));

  /**
   * Changes a setting, or marks it as confirmed by the pilot partner. The value is checked with
   * the same schema the rules use, so a bad value can't stop the rules from running.
   */
  app.put('/config/:key', { config: { access: ['admin'] } }, async (request) => {
    const { key } = z.object({ key: z.string().max(100) }).parse(request.params);
    if (!isSettingKey(key)) throw notFound();
    const body = z
      .strictObject({ value: z.json(), confirmedByPartner: z.boolean() })
      .parse(request.body);
    const parsed = settingSchemas[key].safeParse(body.value);
    if (!parsed.success) {
      throw unprocessable('invalid_setting', `This value is not valid for ${key}`);
    }

    return db.$transaction(async (tx) => {
      const current = await tx.config.findUnique({ where: { key } });
      if (!current) throw notFound();
      const updated = await tx.config.update({
        where: { key },
        data: { value: parsed.data, confirmedByPartner: body.confirmedByPartner },
      });
      // Settings can have decimals, which event data can't, so the value is stored as JSON text.
      const state = (value: unknown, confirmed: boolean) => ({
        key,
        valueJson: canonicalJson(value as never),
        confirmedByPartner: confirmed,
      });
      await recordChange(tx, sourceOf(request), {
        action: 'config.changed',
        // Settings have text keys, so each one gets a fixed UUID made from its key.
        entity: { type: 'config', id: uuidv5(`asili-trace:config:${key}`, uuidv5.URL) },
        organisationId: null,
        before: state(current.value, current.confirmedByPartner),
        after: state(updated.value, updated.confirmedByPartner),
      });
      return updated;
    });
  });
}
