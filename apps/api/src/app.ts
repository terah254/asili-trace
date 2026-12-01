import type { HealthResponse } from '@asili-trace/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';

/** Builds the API without listening on a port, so tests can call it in-process. */
export function buildApp(config: Pick<Config, 'LOG_LEVEL'>): FastifyInstance {
  // Fastify's built-in logger is pino, which writes structured JSON.
  const app = Fastify({ logger: { level: config.LOG_LEVEL } });

  // Liveness only: reports that the process can serve requests, not that its dependencies are up.
  app.get('/health', async (): Promise<HealthResponse> => ({ status: 'ok', service: 'api' }));

  return app;
}
