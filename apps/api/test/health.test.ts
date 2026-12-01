import { healthResponseSchema } from '@asili-trace/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db.js';
import { testConfig } from './support.js';

describe('health and readiness without a database', () => {
  const config = testConfig({ CORS_ORIGINS: 'https://app.example.org' });
  const db = createDb(config.DATABASE_URL);
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp(config, db);
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('reports health in the shared response format', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json())).toEqual({ status: 'ok', service: 'api' });
  });

  it('is not ready, and does not reveal connection details', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: 'not_ready', message: 'The database is not ready' },
    });
  });

  it('sets security headers', async () => {
    const { headers } = await app.inject({ method: 'GET', url: '/health' });

    expect(headers).toMatchObject({
      'content-security-policy': "default-src 'none';frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    expect(headers).toHaveProperty('strict-transport-security');
    expect(headers).not.toHaveProperty('x-powered-by');
  });

  it('only allows listed origins to use CORS', async () => {
    const preflight = (origin: string) =>
      app.inject({
        method: 'OPTIONS',
        url: '/farmers',
        headers: { origin, 'access-control-request-method': 'POST' },
      });

    const allowed = await preflight('https://app.example.org');
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.example.org');

    const refused = await preflight('https://evil.example');
    expect(refused.headers).not.toHaveProperty('access-control-allow-origin');
  });
});

describe('CORS with no allowed origins', () => {
  it('allows no websites', async () => {
    const config = testConfig({ CORS_ORIGINS: '' });
    const app = await buildApp(config, createDb(config.DATABASE_URL));
    try {
      for (const method of ['OPTIONS', 'GET'] as const) {
        const { headers } = await app.inject({
          method,
          url: '/health',
          headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
        });
        expect(headers, method).not.toHaveProperty('access-control-allow-origin');
      }
    } finally {
      await app.close();
    }
  });
});

describe('rate limits', () => {
  it('limits each address, including on paths that do not exist', async () => {
    const config = testConfig({ RATE_LIMIT_MAX: '2' });
    const db = createDb(config.DATABASE_URL);
    const app = await buildApp(config, db);
    try {
      const statuses = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push((await app.inject({ method: 'GET', url: '/missing' })).statusCode);
      }
      expect(statuses).toEqual([404, 404, 429]);
    } finally {
      await app.close();
    }
  });

  it('counts requests with a missing or invalid token', async () => {
    const config = testConfig({ RATE_LIMIT_MAX: '2' });
    const db = createDb(config.DATABASE_URL);
    const app = await buildApp(config, db);
    try {
      const statuses = [];
      for (let i = 0; i < 3; i += 1) {
        const response = await app.inject({
          method: 'GET',
          url: '/farmers',
          headers: { authorization: 'Bearer not-a-token' },
        });
        statuses.push(response.statusCode);
      }
      expect(statuses).toEqual([401, 401, 429]);
    } finally {
      await app.close();
    }
  });

  it('has a lower limit for signing in, and ignores untrusted X-Forwarded-For headers', async () => {
    const config = testConfig({ AUTH_RATE_LIMIT_MAX: '2' });
    const db = createDb(config.DATABASE_URL);
    const app = await buildApp(config, db);
    try {
      const responses = [];
      for (let i = 0; i < 3; i += 1) {
        responses.push(
          await app.inject({
            method: 'POST',
            url: '/auth/login',
            headers: { 'x-forwarded-for': `203.0.113.${i}` },
            payload: {},
          }),
        );
      }
      expect(responses.map(({ statusCode }) => statusCode)).toEqual([400, 400, 429]);
      expect(responses[2]?.json()).toMatchObject({ error: { code: 'rate_limited' } });
    } finally {
      await app.close();
    }
  });
});

describe('access control', () => {
  it('refuses to add a route that does not say who can use it', async () => {
    const config = testConfig();
    const app = await buildApp(config, createDb(config.DATABASE_URL));
    try {
      expect(() => app.get('/open-by-mistake', async () => 'oops')).toThrow(
        /\/open-by-mistake must set config\.access/,
      );
    } finally {
      await app.close();
    }
  });
});
