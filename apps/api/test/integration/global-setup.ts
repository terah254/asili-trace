import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { randomKey } from '../support.js';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
    /** Shared by all test files, so each one can decrypt the farmers another one saved. */
    keys: Record<'APP_ENCRYPTION_KEY' | 'APP_HMAC_SECRET', string>;
  }
}

const apiDirectory = fileURLToPath(new URL('../../', import.meta.url));
const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');

/** Runs the Prisma CLI against the test database. Throws if it fails. */
export function runPrisma(databaseUrl: string, args: string[]): string {
  return execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: apiDirectory,
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' },
  });
}

async function query(url: URL, statements: string[]): Promise<void> {
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Empties the test database, then applies the real migrations to it. */
export default async function setup(project: TestProject): Promise<void> {
  // Only reads this one setting from .env, so the tests never see the real keys.
  const value =
    process.env.TEST_DATABASE_URL ??
    (existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).TEST_DATABASE_URL : undefined);
  if (!value) {
    throw new Error(
      'Integration tests need TEST_DATABASE_URL. See "Develop and test" in README.md',
    );
  }

  const url = new URL(value);
  const name = url.pathname.slice(1);
  // Everything in this database is deleted, so never accept a name that could be a real one.
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error('The database name in TEST_DATABASE_URL must end in _test');
  }

  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = '/postgres';
  await query(maintenanceUrl, [
    `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
    `CREATE DATABASE "${name}"`,
  ]);
  runPrisma(value, ['migrate', 'deploy']);

  project.provide('databaseUrl', value);
  project.provide('keys', { APP_ENCRYPTION_KEY: randomKey(), APP_HMAC_SECRET: randomKey() });
}
