import { describe, expect, it } from 'vitest';
import { isTimeout } from '../src/errors.js';

/** A database error in the shape Prisma 7's PostgreSQL adapter gives, as seen in real failures. */
function databaseError(originalCode: string, originalMessage: string, code = 'P2010') {
  return Object.assign(new Error('Raw query failed'), {
    name: 'PrismaClientKnownRequestError',
    code,
    meta: { driverAdapterError: { cause: { originalCode, originalMessage, kind: 'postgres' } } },
  });
}

describe('isTimeout', () => {
  it.each([
    [
      'PostgreSQL stopped the query',
      databaseError('57014', 'canceling statement due to statement timeout'),
    ],
    [
      'the time limit interrupted PostGIS geometry code',
      databaseError(
        'XX000',
        'lwgeom_intersection_prec: GEOS Error: InterruptedException: Interrupted!',
      ),
    ],
    [
      "Prisma's transaction limit was reached",
      Object.assign(new Error('Transaction expired'), { code: 'P2028' }),
    ],
  ])('is true when %s', (_name, error) => {
    expect(isTimeout(error)).toBe(true);
  });

  it.each([
    ['another internal error', databaseError('XX000', 'some other internal error')],
    ['a unique key violation', databaseError('23505', 'duplicate key value')],
    ['an ordinary error', new Error('something else')],
  ])('is false for %s', (_name, error) => {
    expect(isTimeout(error)).toBe(false);
  });
});
