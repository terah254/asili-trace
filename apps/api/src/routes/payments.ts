import { timingSafeEqual } from 'node:crypto';
import { importStatementSchema, recordPaymentSchema } from '@asili-trace/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf, sourceOf } from '../auth/access.js';
import type { AppContext } from '../context.js';
import { notFound, unprocessable } from '../errors.js';
import { recordTransactionStatusResult } from '../mpesa.js';
import { importStatement, paymentInclude, paymentView, recordPayment } from '../payments.js';
import { StatementError } from '../statement.js';
import { HEAVY_RATE_LIMIT, idParam, pageQuery } from './common.js';
import { findFarmer } from './farmers.js';

// Payments (SPEC section 7.9). Cooperative managers record and import them. Admins can read them.

const MANAGERS = ['coop_manager'] as const;
const READERS = ['coop_manager', 'admin'] as const;

const listSchema = z.object({
  verificationStatus: z.enum(['unverified', 'pending', 'verified', 'failed']).optional(),
});

/** Statements can be a few megabytes. */
const IMPORT_BODY_LIMIT = 6 * 1024 * 1024;

/** Daraja's servers post results, so allow far more than one person would send. */
const callbackOptions = {
  config: { access: 'public' as const, rateLimit: { max: 6000, timeWindow: '1 minute' } },
};

export function registerPaymentRoutes(
  app: FastifyInstance,
  { config, db, privacy }: AppContext,
): void {
  const source = (request: FastifyRequest) => ({
    ...sourceOf(request),
    userId: actorOf(request).userId,
  });
  const scope = (request: FastifyRequest) => {
    const actor = actorOf(request);
    return actor.role === 'admin' ? {} : { cooperativeId: actor.organisationId ?? '' };
  };

  app.post('/payments', { config: { access: MANAGERS } }, async (request, reply) => {
    const input = recordPaymentSchema.parse(request.body);
    const payment = await db.$transaction((tx) =>
      recordPayment(tx, config, privacy, actorOf(request), source(request), input),
    );
    const saved = await db.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: paymentInclude,
    });
    return reply.code(201).send(paymentView(saved));
  });

  /** Imports the cooperative's M-Pesa statement. Returns what happened to each row. */
  app.post(
    '/payments/import',
    { config: { access: MANAGERS, rateLimit: HEAVY_RATE_LIMIT }, bodyLimit: IMPORT_BODY_LIMIT },
    async (request) => {
      const { csv, preview } = importStatementSchema.parse(request.body);
      try {
        const rows = await importStatement(
          db,
          config,
          privacy,
          actorOf(request),
          source(request),
          csv,
          preview,
        );
        const count = (outcome: string) => rows.filter((row) => row.outcome === outcome).length;
        return {
          preview,
          recorded: count('recorded'),
          alreadyRecorded: count('already_recorded'),
          skipped: count('skipped'),
          rows,
        };
      } catch (error) {
        if (error instanceof StatementError)
          throw unprocessable('statement_unreadable', error.message);
        throw error;
      }
    },
  );

  app.get('/payments', { config: { access: READERS } }, async (request) => {
    const { verificationStatus, ...rest } = request.query as Record<string, unknown>;
    const filter = listSchema.parse({ verificationStatus });
    const { where, page } = pageQuery(request, rest);
    const items = await db.payment.findMany({
      where: {
        ...where,
        ...scope(request),
        ...(filter.verificationStatus ? { verificationStatus: filter.verificationStatus } : {}),
      },
      include: paymentInclude,
      ...page,
    });
    return { items: items.map(paymentView) };
  });

  app.get('/payments/:id', { config: { access: READERS } }, async (request) => {
    const payment = await db.payment.findFirst({
      where: { id: idParam(request), ...scope(request) },
      include: paymentInclude,
    });
    if (!payment) throw notFound();
    return paymentView(payment);
  });

  app.get('/farmers/:id/payments', { config: { access: READERS } }, async (request) => {
    const farmer = await findFarmer(db, actorOf(request), idParam(request));
    const items = await db.payment.findMany({
      where: { farmerId: farmer.id },
      include: paymentInclude,
      orderBy: { paidAt: 'asc' },
    });
    return { items: items.map(paymentView) };
  });

  // --- Daraja callbacks. Without the M-Pesa settings, they don't exist. ------------------------

  const secret = config.MPESA_CALLBACK_SECRET;
  function checkSecret(request: FastifyRequest): void {
    const given = Buffer.from(
      z.object({ secret: z.string().max(100) }).parse(request.params).secret,
      'base64url',
    );
    if (!secret || given.length !== secret.length || !timingSafeEqual(given, secret)) {
      throw notFound();
    }
  }

  app.post(
    '/webhooks/mpesa/:secret/transaction-status/result',
    callbackOptions,
    async (request) => {
      checkSecret(request);
      const applied = await recordTransactionStatusResult(db, request.body);
      if (!applied) request.log.warn('a Daraja result matched no payment that was waiting');
      return { ResultCode: 0, ResultDesc: 'Accepted' };
    },
  );

  /** Daraja gave up waiting. The worker asks again later, up to its limit. */
  app.post(
    '/webhooks/mpesa/:secret/transaction-status/timeout',
    callbackOptions,
    async (request) => {
      checkSecret(request);
      request.log.warn('Daraja reported a timeout for a transaction status request');
      return { ResultCode: 0, ResultDesc: 'Accepted' };
    },
  );
}
