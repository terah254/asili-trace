import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

/**
 * Creates a client that connects when the first query runs.
 *
 * The database stops any query after 4 seconds, including time spent waiting for a lock. Without a
 * limit, one slow check could hold a shared lock and block every cooperative. It's shorter than
 * Prisma's 5-second transaction limit, which doesn't stop a query that's already running.
 */
export function createDb(connectionString: string): Db {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 4_000,
      idle_in_transaction_session_timeout: 10_000,
    }),
    // The other formats can print query arguments, which may include personal data.
    errorFormat: 'minimal',
  });
}

/**
 * Makes transactions that use the same name run one at a time, until each one ends. This stops
 * two simultaneous requests from missing each other in a check that compares records.
 */
export async function lockForCheck(tx: Tx, name: 'plots' | 'farmers' | 'admins'): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asili:${name}`}, 0))`;
}
