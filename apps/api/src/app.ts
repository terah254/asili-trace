import type { HealthResponse } from '@asili-trace/shared';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { registerAccessControl } from './auth/access.js';
import { registerAuthRoutes } from './auth/routes.js';
import { mlComplianceAgent, type ComplianceAgent } from './compliance.js';
import type { Config } from './config.js';
import type { AppContext } from './context.js';
import type { Db } from './db.js';
import { ApiError, registerErrorHandling } from './errors.js';
import { errorReportingHook, postTo, type ErrorReportSender } from './monitoring.js';
import { Privacy } from './privacy.js';
import { registerComplianceRoutes } from './routes/compliance.js';
import { registerDeliveryRoutes } from './routes/deliveries.js';
import { registerFarmerRoutes } from './routes/farmers.js';
import { registerFlagRoutes } from './routes/flags.js';
import { registerLotRoutes } from './routes/lots.js';
import { registerMetricsRoutes } from './routes/metrics.js';
import { registerOrganisationRoutes } from './routes/organisations.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerPlotRoutes } from './routes/plots.js';
import { registerQualityRoutes } from './routes/quality.js';
import { registerUserRoutes } from './routes/users.js';
import { registerVerifyRoutes } from './routes/verify.js';
import { redactWebhookUrl, registerWebhookRoutes } from './routes/webhooks.js';

/** Services the API calls. Tests pass fakes. */
export interface AppServices {
  readonly complianceAgent?: ComplianceAgent | null;
  /** Where error reports go. By default, ERROR_REPORT_URL if it's set. */
  readonly errorReport?: ErrorReportSender | null;
}

/** Builds the API without listening on a port, so tests can call it in-process. */
export async function buildApp(
  config: Config,
  db: Db,
  services: AppServices = {},
): Promise<FastifyInstance> {
  const sendReport =
    services.errorReport !== undefined
      ? services.errorReport
      : config.ERROR_REPORT_URL
        ? postTo(config.ERROR_REPORT_URL)
        : null;
  const app = Fastify({
    // Fastify's built-in logger is pino, which writes structured JSON. Request bodies and headers
    // aren't logged.
    logger: {
      level: config.LOG_LEVEL,
      ...(sendReport
        ? { hooks: { logMethod: errorReportingHook(sendReport, config.DEPLOYMENT_NAME) } }
        : {}),
      serializers: {
        // Fastify's usual request fields, with the callback secret hidden.
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: redactWebhookUrl(request.url),
          ...(request.hostname ? { host: request.hostname } : {}),
          ...(request.ip ? { remoteAddress: request.ip } : {}),
        }),
      },
    },
    // Saved in the audit log. Fastify's default IDs start again whenever the API restarts.
    genReqId: () => uuidv7(),
    trustProxy: config.TRUSTED_PROXIES.length > 0 ? config.TRUSTED_PROXIES : false,
  });

  // These apply to every route, so they must be registered first.
  await app.register(helmet, {
    // The API only returns JSON, so a browser never needs to load anything from it.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(cors, {
    origin: config.CORS_ORIGINS,
    methods: ['GET', 'POST', 'PATCH', 'PUT'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
  });
  await app.register(rateLimit, { max: config.RATE_LIMIT_MAX, timeWindow: '1 minute' });
  // Africa's Talking sends form-encoded callbacks. Every other endpoint is authenticated with a
  // bearer token, not cookies, so accepting forms doesn't make cross-site requests possible.
  await app.register(formbody);
  registerErrorHandling(app);
  registerAccessControl(app, db, config);

  // Responses can contain personal data or tokens, so nothing may store them.
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  // Liveness only: reports that the process can serve requests, not that its dependencies are up.
  app.get(
    '/health',
    { config: { access: 'public', rateLimit: false } },
    async (): Promise<HealthResponse> => ({ status: 'ok', service: 'api' }),
  );

  // Readiness: the database is reachable, and PostGIS and the migrated tables are there.
  app.get('/ready', { config: { access: 'public' } }, async (request): Promise<HealthResponse> => {
    try {
      await db.$queryRaw`SELECT postgis_lib_version(), (SELECT count(*) FROM "config")`;
    } catch (error) {
      // Only the error type, because database messages can include connection details.
      request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'not ready');
      throw new ApiError(503, 'not_ready', 'The database is not ready');
    }
    return { status: 'ok', service: 'api' };
  });

  const complianceAgent =
    services.complianceAgent !== undefined
      ? services.complianceAgent
      : config.ML_URL
        ? mlComplianceAgent(config.ML_URL)
        : null;
  const context: AppContext = { config, db, privacy: new Privacy(config), complianceAgent };
  registerAuthRoutes(app, context);
  registerOrganisationRoutes(app, context);
  registerUserRoutes(app, context);
  registerFarmerRoutes(app, context);
  registerPlotRoutes(app, context);
  registerDeliveryRoutes(app, context);
  registerLotRoutes(app, context);
  registerFlagRoutes(app, context);
  registerWebhookRoutes(app, context);
  registerVerifyRoutes(app, context);
  registerQualityRoutes(app, context);
  registerComplianceRoutes(app, context);
  registerPaymentRoutes(app, context);
  registerMetricsRoutes(app, context);

  return app;
}
