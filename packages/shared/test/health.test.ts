import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from '../src/index.js';

describe('healthResponseSchema', () => {
  it('accepts a healthy response', () => {
    const body = { status: 'ok', service: 'api' };
    expect(healthResponseSchema.parse(body)).toEqual(body);
  });

  it.each([
    ['a status other than ok', { status: 'down', service: 'api' }],
    ['a missing service name', { status: 'ok' }],
    ['unexpected fields', { status: 'ok', service: 'api', hostname: 'internal-1' }],
  ])('rejects %s', (_case, body) => {
    expect(healthResponseSchema.safeParse(body).success).toBe(false);
  });
});
