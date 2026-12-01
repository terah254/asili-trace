import type { UserRole } from '@asili-trace/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { unprocessable } from '../errors.js';

/** Staff who can record data for their own cooperative. */
export const COOP_STAFF = ['clerk', 'coop_manager'] as const satisfies readonly UserRole[];
/** Admins can read every cooperative's data, but can't record any. */
export const COOP_READERS = [...COOP_STAFF, 'admin'] as const satisfies readonly UserRole[];

const CLOCK_SKEW_MS = 5 * 60 * 1000;

const idParamsSchema = z.object({ id: z.uuid() });

export function idParam(request: FastifyRequest): string {
  return idParamsSchema.parse(request.params).id;
}

const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** The last ID on the previous page. UUIDv7 IDs sort by creation time. */
  after: z.uuid().optional(),
});

/** Prisma options for one page of results, oldest first. Combine `where` with the scope. */
export function pageQuery(request: FastifyRequest) {
  const { limit, after } = pageSchema.parse(request.query);
  return {
    where: after ? { id: { gt: after } } : {},
    page: { take: limit, orderBy: { id: 'asc' as const } },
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
