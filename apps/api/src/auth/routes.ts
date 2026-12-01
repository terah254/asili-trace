import { deviceLoginSchema, passwordLoginSchema, refreshSchema } from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { sourceOf } from './access.js';
import { loginWithDevice, loginWithPassword, logout, refreshTokens } from './sessions.js';

export function registerAuthRoutes(app: FastifyInstance, { db, config }: AppContext): void {
  const options = {
    config: {
      access: 'public' as const,
      rateLimit: { max: config.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' },
    },
  };

  app.post('/auth/login', options, (request) =>
    loginWithPassword(db, config, sourceOf(request), passwordLoginSchema.parse(request.body)),
  );

  app.post('/auth/device-login', options, (request) =>
    loginWithDevice(db, config, sourceOf(request), deviceLoginSchema.parse(request.body)),
  );

  app.post('/auth/refresh', options, (request) =>
    refreshTokens(db, config, sourceOf(request), refreshSchema.parse(request.body).refreshToken),
  );

  app.post('/auth/logout', options, async (request, reply) => {
    await logout(db, sourceOf(request), refreshSchema.parse(request.body).refreshToken);
    return reply.code(204).send();
  });
}
