import { createPrivateKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const KEYS = ['APP_ENCRYPTION_KEY', 'APP_HMAC_SECRET', 'JWT_SECRET'] as const;

describe('infra/init-env.mjs', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'asili-init-env-'));
    copyFileSync(join(repository, '.env.example'), join(directory, '.env.example'));
  });
  afterEach(() => rmSync(directory, { recursive: true }));

  const envPath = () => join(directory, '.env');
  const readEnv = () => parseEnv(readFileSync(envPath(), 'utf8'));
  const run = () =>
    execFileSync(process.execPath, [join(repository, 'infra/init-env.mjs'), directory], {
      encoding: 'utf8',
    });

  it('turns .env.example into a configuration the API accepts, without printing keys', () => {
    const output = run();
    const env = readEnv();

    const config = loadConfig(env as NodeJS.ProcessEnv);
    expect(config.APP_ENCRYPTION_KEY).toHaveLength(32);
    for (const key of KEYS) expect(output).not.toContain(env[key]);
  });

  it('makes an Ed25519 signing key for the compliance agent', () => {
    run();
    const key = readEnv().AGENT_SIGNING_KEY ?? '';
    // Any 32 bytes are an Ed25519 private key. Node reads it as one, which proves the length.
    const seed = Buffer.from(key, 'base64');
    expect(seed).toHaveLength(32);
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
    expect(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }).asymmetricKeyType).toBe(
      'ed25519',
    );
  });

  it('changes nothing when run again', () => {
    run();
    const before = readFileSync(envPath(), 'utf8');
    run();
    expect(readFileSync(envPath(), 'utf8')).toBe(before);
  });

  it('keeps existing values and only fills in what is missing or blank', () => {
    writeFileSync(
      envPath(),
      'POSTGRES_PASSWORD=my-own-password\r\nJWT_SECRET=already-set\r\nAPP_HMAC_SECRET=',
    );
    run();
    const env = readEnv();

    expect(env).toMatchObject({
      POSTGRES_PASSWORD: 'my-own-password',
      JWT_SECRET: 'already-set',
      API_PORT: '4000',
    });
    expect(env.APP_HMAC_SECRET).toMatch(/^[\w+/]{43}=$/);
    expect(env.APP_ENCRYPTION_KEY).toMatch(/^[\w+/]{43}=$/);
  });

  it('is needed because .env.example has no usable keys', () => {
    const example = parseEnv(readFileSync(join(repository, '.env.example'), 'utf8'));
    for (const key of KEYS) expect(example[key]).toBe('');
  });
});
