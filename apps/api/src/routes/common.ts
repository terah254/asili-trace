import type { UserRole } from '@asili-trace/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { unprocessable } from '../errors.js';

/** Staff who can record data for their own cooperative. */
export const COOP_STAFF = ['clerk', 'coop_manager'] as const satisfies readonly UserRole[];
/** Admins can read every cooperative's data, but can't record any. */
export const COOP_READERS = [...COOP_STAFF, 'admin'] as const satisfies readonly UserRole[];

/**
 * A lower rate limit for requests that take much more work than usual, such as building an
 * evidence pack or importing a statement: per address, as for the general limit.
 */
export const HEAVY_RATE_LIMIT = { max: 10, timeWindow: '1 minute' } as const;

const CLOCK_SKEW_MS = 5 * 60 * 1000;

const idParamsSchema = z.object({ id: z.uuid() });

export function idParam(request: FastifyRequest): string {
  return idParamsSchema.parse(request.params).id;
}

const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** The last ID on the previous page. UUIDv7 IDs sort by creation time. */
  after: z.uuid().optional(),
  /** asc is oldest first, desc newest first. */
  order: z.enum(['asc', 'desc']).default('asc'),
});

/**
 * Prisma options for one page of results. Combine `where` with the scope. Pass `query` without
 * the route's own filters if it has any.
 */
export function pageQuery(request: FastifyRequest, query: unknown = request.query) {
  const { limit, after, order } = pageSchema.parse(query);
  return {
    where: after ? { id: order === 'asc' ? { gt: after } : { lt: after } } : {},
    page: { take: limit, orderBy: { id: order } },
  };
}

/** Rejects future times. Small differences between clocks are allowed and stored as "now". */
export function pastTime(value: string, field: string): Date {
  const time = new Date(value);
  const now = new Date();
  if (time.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw unprocessable('time_in_future', `${field} is in the future`);
  }
  return time > now ? now : time;
}
