/** A value SQLite can store. Booleans are stored as 0 or 1. */
export type SqlValue = string | number | null;

/** Runs SQL statements. Values are always passed as parameters, never built into the SQL. */
export interface SqlExecutor {
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | null>;
}

export interface SqlDatabase extends SqlExecutor {
  /**
   * Runs `task` in one transaction: all of its changes are saved, or none are. Use only the `tx`
   * it's given inside the task.
   */
  transaction<T>(task: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

/** The plain connection each platform provides: expo-sqlite on the phone, node:sqlite in tests. */
export interface SqlConnection extends SqlExecutor {
  exec(sql: string): Promise<void>;
}

/**
 * Makes a connection safe to share: statements run one at a time, and nothing else can run in
 * the middle of a transaction. expo-sqlite's own non-exclusive transactions would include any
 * other query that happens to run at the same time, and its exclusive ones open a second
 * connection, which would need the encryption key again.
 */
export function serialised(connection: SqlConnection): SqlDatabase {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    run: (sql, params) => enqueue(() => connection.run(sql, params)),
    all: (sql, params) => enqueue(() => connection.all(sql, params)),
    get: (sql, params) => enqueue(() => connection.get(sql, params)),
    transaction: (task) =>
      enqueue(async () => {
        await connection.exec('BEGIN IMMEDIATE');
        try {
          const result = await task(connection);
          await connection.exec('COMMIT');
          return result;
        } catch (error) {
          await connection.exec('ROLLBACK');
          throw error;
        }
      }),
  };
}

/**
 * The phone's tables. Increase `SCHEMA_VERSION` and add a step to `migrate` for every change.
 * Personal details are stored here so clerks can work offline. On the phone, the whole file is
 * encrypted with SQLCipher.
 */
export const SCHEMA_VERSION = 1;

export async function migrate(connection: SqlConnection): Promise<void> {
  const row = await connection.get<{ user_version: number }>('PRAGMA user_version');
  const version = row?.user_version ?? 0;
  if (version > SCHEMA_VERSION) {
    throw new Error(`The local database is from a newer app version (${version})`);
  }
  if (version >= SCHEMA_VERSION) return;

  await connection.exec('BEGIN IMMEDIATE');
  try {
    if (version < 1) {
      await connection.exec(`
        CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);

        -- sync: 'synced' came from the server; 'pending' is waiting to be sent; 'failed' was refused.
        CREATE TABLE farmer (
          id TEXT PRIMARY KEY,
          member_number TEXT NOT NULL,
          full_name TEXT NOT NULL,
          has_consent INTEGER NOT NULL,
          sync TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX farmer_name ON farmer (full_name);

        -- Exact locations are only kept until the plot is sent. The server keeps them.
        CREATE TABLE plot (
          id TEXT PRIMARY KEY,
          farmer_id TEXT NOT NULL,
          crop TEXT NOT NULL,
          capture_method TEXT NOT NULL,
          area_ha TEXT,
          status TEXT NOT NULL,
          sync TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX plot_farmer ON plot (farmer_id);

        CREATE TABLE delivery (
          id TEXT PRIMARY KEY,
          farmer_id TEXT NOT NULL,
          plot_id TEXT NOT NULL,
          crop TEXT NOT NULL,
          weight_kg TEXT NOT NULL,
          grade TEXT NOT NULL,
          delivered_at TEXT NOT NULL,
          collection_point TEXT NOT NULL,
          sync TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX delivery_time ON delivery (delivered_at);

        CREATE TABLE consent_text (version TEXT PRIMARY KEY, language TEXT NOT NULL, body TEXT NOT NULL);

        -- Requests waiting to be sent, in the order they were made. The ID is also the request's
        -- Idempotency-Key, so sending one twice can't record anything twice. The body is removed
        -- once the server has accepted it.
        CREATE TABLE outbox (
          id TEXT PRIMARY KEY,
          seq INTEGER NOT NULL UNIQUE,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          body TEXT,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          state TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          created_at TEXT NOT NULL,
          sent_at TEXT
        );
        CREATE INDEX outbox_state ON outbox (state, seq);
      `);
    }
    await connection.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    await connection.exec('COMMIT');
  } catch (error) {
    await connection.exec('ROLLBACK');
    throw error;
  }
}
