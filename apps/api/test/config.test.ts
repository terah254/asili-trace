import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { randomKey, testEnv } from './support.js';

const required = {
  DATABASE_URL: 'postgresql://user:password@localhost:5432/db',
  APP_ENCRYPTION_KEY: randomKey(),
  APP_HMAC_SECRET: randomKey(),
  JWT_SECRET: randomKey(),
};

describe('loadConfig', () => {
  it('uses safe defaults', () => {
    expect(loadConfig(required)).toMatchObject({
      API_HOST: '127.0.0.1',
      API_PORT: 4000,
      LOG_LEVEL: 'info',
      APP_ENCRYPTION_KEY_ID: 'k1',
      APP_ENCRYPTION_OLD_KEYS: [],
      ACCESS_TOKEN_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_DAYS: 14,
      CORS_ORIGINS: [],
      TRUSTED_PROXIES: [],
    });
  });

  it('reads values from the environment', () => {
    const oldKey = randomKey();
    const config = loadConfig({
      ...required,
      API_HOST: '0.0.0.0',
      API_PORT: '4100',
      APP_ENCRYPTION_KEY_ID: 'k2',
      APP_ENCRYPTION_OLD_KEYS: `k1:${oldKey}`,
      CORS_ORIGINS: 'https://app.example.org, http://localhost:3000',
      TRUSTED_PROXIES: '10.0.0.1, 172.16.0.0/12',
    });

    expect(config).toMatchObject({
      API_HOST: '0.0.0.0',
      API_PORT: 4100,
      CORS_ORIGINS: ['https://app.example.org', 'http://localhost:3000'],
      TRUSTED_PROXIES: ['10.0.0.1', '172.16.0.0/12'],
    });
    expect(config.APP_ENCRYPTION_OLD_KEYS).toEqual([['k1', Buffer.from(oldKey, 'base64')]]);
  });

  it.each(Object.keys(required))('needs %s', (name) => {
    expect(() => loadConfig({ ...required, [name]: undefined })).toThrow(name);
    expect(() => loadConfig({ ...required, [name]: '' })).toThrow(name);
  });

  it.each([
    ['API_PORT', '0'],
    ['API_PORT', '65536'],
    ['API_PORT', '40.5'],
    ['API_PORT', 'not-a-port'],
    ['DATABASE_URL', 'mysql://localhost/db'],
    ['APP_HMAC_SECRET', Buffer.alloc(16, 1).toString('base64')],
    ['APP_ENCRYPTION_KEY', 'not base64!'],
    ['APP_ENCRYPTION_OLD_KEYS', 'k0'],
    ['APP_ENCRYPTION_OLD_KEYS', 'k0:not base64!'],
    ['APP_ENCRYPTION_OLD_KEYS', `k1:${randomKey()}`],
    ['CORS_ORIGINS', '*'],
    ['CORS_ORIGINS', 'https://app.example.org/path'],
    ['CORS_ORIGINS', 'app.example.org'],
    ['TRUSTED_PROXIES', 'true'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => loadConfig(testEnv({ [name]: value }))).toThrow(name);
  });

  it('rejects one key used for two purposes', () => {
    const key = randomKey();
    expect(() => loadConfig(testEnv({ APP_HMAC_SECRET: key, JWT_SECRET: key }))).toThrow(
      'JWT_SECRET',
    );
  });

  it('does not leak the rejected value in the error message', () => {
    expect(() => loadConfig({ ...required, LOG_LEVEL: 'super-secret-value' })).toThrow(
      /^Invalid environment variables: LOG_LEVEL$/,
    );
  });
});
