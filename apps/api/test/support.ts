import { randomBytes } from 'node:crypto';
import { loadConfig, type Config } from '../src/config.js';

export const randomKey = () => randomBytes(32).toString('base64');

/** A valid environment with new random keys. */
export function testEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    LOG_LEVEL: 'silent',
    // Nothing listens on port 1. Tests that use the database pass their own URL.
    DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none',
    APP_ENCRYPTION_KEY: randomKey(),
    APP_HMAC_SECRET: randomKey(),
    JWT_SECRET: randomKey(),
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '100000',
    ...overrides,
  };
}

export const testConfig = (overrides?: NodeJS.ProcessEnv): Config => loadConfig(testEnv(overrides));
