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
