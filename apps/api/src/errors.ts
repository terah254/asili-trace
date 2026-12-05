import type { FastifyError, FastifyInstance } from 'fastify';
import { z, ZodError } from 'zod';
import { Prisma } from './generated/prisma/client.js';

/** An error whose code and message are safe to show to the caller. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Also used for records in other organisations, so a response never shows that they exist. */
export const notFound = () => new ApiError(404, 'not_found', 'Not found');
export const forbidden = () =>
  new ApiError(403, 'forbidden', 'You do not have permission to do this');
export const unauthenticated = () =>
  new ApiError(401, 'unauthenticated', 'Sign in to use this endpoint');
export const unprocessable = (code: string, message: string) => new ApiError(422, code, message);

/** Every error response has the form `{ error: { code, message, issues? } }`. */
export function registerErrorHandling(app: FastifyInstance): void {
  // Limits unknown paths too, so they can't be used to get around the rate limit.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, async () => {
    throw notFound();
  });

  app.setErrorHandler<FastifyError | Error>((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }

    if (error instanceof ZodError) {
      // Zod messages describe the rule and don't repeat the value, which may be personal data.
      const issues = error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
      return reply
        .code(400)
        .send({ error: { code: 'invalid_request', message: 'Invalid request', issues } });
    }

    // A unique key already exists, for example an ID that the field app chose.
    const isDuplicate =
      (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') ||
      sqlStateOf(error) === '23505';
    if (isDuplicate) {
      return reply
        .code(409)
        .send({ error: { code: 'conflict', message: 'This record already exists' } });
    }

    // A query or transaction took too long, often while waiting for a lock. Nothing was saved.
    if (isTimeout(error)) {
      request.log.warn({ errorName: error.name }, 'database timeout');
      return reply
        .code(503)
        .header('retry-after', '5')
        .send({ error: { code: 'busy', message: 'The system is busy. Please try again' } });
    }

    // Fastify's own errors, such as invalid JSON, a body that's too large or too many requests.
    if ('statusCode' in error && error.statusCode !== undefined && error.statusCode < 500) {
      const code = error.statusCode === 429 ? 'rate_limited' : 'invalid_request';
      return reply.code(error.statusCode).send({ error: { code, message: error.message } });
    }

    // Database messages can include the values in a failed query, so only log types and codes.
    const isDatabaseError = error.name.startsWith('PrismaClient');
    request.log.error(
      isDatabaseError
        ? {
            errorName: error.name,
            errorCode: 'code' in error ? error.code : undefined,
            sqlState: sqlStateOf(error),
          }
        : { err: error },
      'request failed',
    );
    return reply
      .code(500)
      .send({ error: { code: 'internal_error', message: 'Something went wrong' } });
  });
}

/**
 * True if the database stopped a query for taking too long (57014), or Prisma's transaction limit
 * was reached (P2028). When the limit interrupts PostGIS's geometry library, PostgreSQL reports a
 * general internal error (XX000) from GEOS instead, so that's recognised by its message.
 */
export function isTimeout(error: Error): boolean {
  const cause = databaseCauseOf(error);
  return (
    cause?.originalCode === '57014' ||
    (cause?.originalCode === 'XX000' &&
      cause.originalMessage?.includes('GEOS Error: InterruptedException') === true) ||
    ('code' in error && error.code === 'P2028')
  );
}

/** PostgreSQL's five-character error code, such as 42601 for a syntax error. */
function sqlStateOf(error: Error): string | undefined {
  return databaseCauseOf(error)?.originalCode;
}

/** PostgreSQL's error code and message. The message can include data, so it must never be logged. */
function databaseCauseOf(error: Error) {
  const parsed = z
    .object({
      meta: z.object({
        driverAdapterError: z.object({
          cause: z.object({
            originalCode: z.string().regex(/^[0-9A-Z]{5}$/),
            originalMessage: z.string().optional(),
          }),
        }),
      }),
    })
    .safeParse(error);
  return parsed.data?.meta.driverAdapterError.cause;
}

/**
 * A short code for an error, safe to store and log: its name, plus its status if it has one, such
 * as `ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE` from Hedera. Messages aren't used, in case
 * one ever contains something private.
 */
export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  const status = (error as { status?: unknown }).status;
  const code =
    status !== undefined && status !== null ? `${error.name}:${String(status)}` : error.name;
  return code.slice(0, 120);
}
