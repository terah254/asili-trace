import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { notFound } from '../errors.js';
import { recordDeliveryReport } from '../sms.js';
import { handleUssd } from '../ussd.js';

// Callbacks from Africa's Talking. Its documentation doesn't describe any signature, so the
// callback addresses contain a secret instead (AT_CALLBACK_SECRET, base64url-encoded in the path).
// Without the secret, these endpoints don't exist. The log hides the secret (see app.ts).

const ussdSchema = z.object({
  sessionId: z.string().min(1).max(200),
  serviceCode: z.string().max(50).optional(),
  phoneNumber: z.string().max(30),
  networkCode: z.string().max(20).optional(),
  text: z.string().max(500).default(''),
});

const deliveryReportSchema = z.object({
  id: z.string().min(1).max(200),
  status: z.string().min(1).max(50),
  failureReason: z.string().max(100).optional(),
});

/** Callbacks come from Africa's Talking's servers, so allow far more than one person would send. */
const options = {
  config: { access: 'public' as const, rateLimit: { max: 6000, timeWindow: '1 minute' } },
};

export function registerWebhookRoutes(app: FastifyInstance, { db, privacy, config }: AppContext) {
  const secret = config.AT_CALLBACK_SECRET;

  function checkSecret(request: FastifyRequest): void {
    const given = Buffer.from(
      z.object({ secret: z.string().max(100) }).parse(request.params).secret,
      'base64url',
    );
    if (!secret || given.length !== secret.length || !timingSafeEqual(given, secret)) {
      throw notFound();
    }
  }

  app.post('/webhooks/africastalking/:secret/ussd', options, async (request, reply) => {
    checkSecret(request);
    const body = ussdSchema.parse(request.body);
    let response: string;
    try {
      response = await handleUssd(db, privacy, body);
    } catch (error) {
      // A plain END reply. An error status would end the session without a message.
      request.log.error({ errorName: (error as Error).name }, 'USSD request failed');
      response = 'END Sorry, something went wrong. Please try again later.';
    }
    return reply.type('text/plain; charset=utf-8').send(response);
  });

  app.post('/webhooks/africastalking/:secret/sms-delivery', options, async (request, reply) => {
    checkSecret(request);
    const report = deliveryReportSchema.parse(request.body);
    await recordDeliveryReport(db, report);
    return reply.type('text/plain; charset=utf-8').send('OK');
  });
}

/** Hides the callback secret in logged URLs. */
export function redactWebhookUrl(url: string): string {
  return url.replace(/^\/webhooks\/africastalking\/[^/]+/, '/webhooks/africastalking/[secret]');
}
