import { Prisma } from '@prisma/client';

/**
 * True when `err` is a Prisma unique-constraint violation (P2002) involving
 * `field`. Prisma reports `meta.target` as a field-name array (or, for some
 * drivers, the constraint name string) — both are handled.
 */
export function isUniqueViolation(err: unknown, field: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false;
  }
  const target: unknown = err.meta?.target;
  if (Array.isArray(target)) {
    return target.some((t) => t === field);
  }
  return typeof target === 'string' && target.includes(field);
}

/**
 * True when `err` is a unique violation (P2002) raised while writing `model`.
 *
 * On RLS-enabled tables PostgreSQL omits the key detail from the error, so
 * Prisma reports `meta.target = null` and `isUniqueViolation(err, field)`
 * cannot match. Use this only for models whose single non-primary-key unique
 * constraint is the one being handled (ids are server-generated UUIDs).
 */
export function isUniqueViolationOnModel(err: unknown, model: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false;
  }
  return err.meta?.modelName === model;
}

const EXCLUSION_VIOLATION_SQLSTATE = '23P01';

function hasSqlState(value: unknown, code: string): boolean {
  return typeof value === 'object' && value !== null && 'code' in value && value.code === code;
}

/**
 * True when `err` is a PostgreSQL exclusion-constraint violation (SQLSTATE
 * 23P01), optionally for a specific `constraint`. Prisma has no dedicated
 * error code for it, so it surfaces as an unknown request error (or P2010 for
 * raw queries) whose message / meta carries the SQLSTATE and constraint name.
 */
export function isExclusionViolation(err: unknown, constraint?: string): boolean {
  let matched = false;
  let text = '';
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    const meta: unknown = err.meta;
    matched =
      hasSqlState(meta, EXCLUSION_VIOLATION_SQLSTATE) ||
      (typeof meta === 'object' &&
        meta !== null &&
        'driverAdapterError' in meta &&
        hasSqlState(meta.driverAdapterError, EXCLUSION_VIOLATION_SQLSTATE)) ||
      err.message.includes(EXCLUSION_VIOLATION_SQLSTATE) ||
      err.message.includes('conflicting key value violates exclusion constraint');
    text = `${err.message} ${JSON.stringify(err.meta ?? {})}`;
  } else if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    matched =
      err.message.includes(EXCLUSION_VIOLATION_SQLSTATE) ||
      err.message.includes('conflicting key value violates exclusion constraint');
    text = err.message;
  }
  if (!matched) return false;
  return constraint === undefined || text.includes(constraint);
}
