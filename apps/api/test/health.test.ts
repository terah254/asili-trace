import { healthResponseSchema } from '@asili-trace/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('GET /health', () => {
  const app = buildApp({ LOG_LEVEL: 'silent' });
  afterAll(() => app.close());

  it('returns OK in the shared response format', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json())).toEqual({ status: 'ok', service: 'api' });
  });
});
