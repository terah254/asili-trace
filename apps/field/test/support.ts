import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { uuidv7 } from '@asili-trace/shared';
import type { SecretStore } from '../src/core/api';
import {
  migrate,
  serialised,
  type SqlConnection,
  type SqlDatabase,
  type SqlValue,
} from '../src/core/database';

/**
 * The phone's database code, running on Node's built-in SQLite instead of expo-sqlite. The SQL is
 * the same. Only encryption is missing, because Node's SQLite has no SQLCipher.
 */
export async function testDatabase(): Promise<SqlDatabase> {
  const db = new DatabaseSync(':memory:');
  const params = (values: readonly SqlValue[] = []) => values as SqlValue[];
  const connection: SqlConnection = {
    exec: async (sql) => {
      db.exec(sql);
    },
    run: async (sql, values) => ({
      changes: Number(db.prepare(sql).run(...params(values)).changes),
    }),
    all: async <T>(sql: string, values?: readonly SqlValue[]) =>
      db.prepare(sql).all(...params(values)) as T[],
    get: async <T>(sql: string, values?: readonly SqlValue[]) =>
      (db.prepare(sql).get(...params(values)) as T | undefined) ?? null,
  };
  await migrate(connection);
  return serialised(connection);
}

export const newId = () => uuidv7(randomBytes(10));

export function memorySecrets(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}

/** A location reading, as expo-location would report it. */
export function sample(
  longitude: number,
  latitude: number,
  options: { accuracy?: number | null; at?: number; mocked?: boolean } = {},
) {
  return {
    coords: {
      longitude,
      latitude,
      accuracy: options.accuracy === undefined ? 5 : options.accuracy,
    },
    timestamp: options.at ?? Date.now(),
    ...(options.mocked === undefined ? {} : { mocked: options.mocked }),
  };
}
