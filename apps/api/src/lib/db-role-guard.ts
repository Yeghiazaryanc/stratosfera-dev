import { setTimeout as delay } from 'node:timers/promises';
import { prisma } from '@stratosfera/db';
import { z } from 'zod';
import type { Logger } from './logger';

const RoleRowsSchema = z.array(
  z.object({ role_name: z.string(), rolsuper: z.boolean(), rolbypassrls: z.boolean() }),
);

export type DbRoleQuery = () => Promise<unknown>;

/** Attributes of the role behind the app pool (`DATABASE_URL`). */
export const queryAppDbRole: DbRoleQuery = () =>
  prisma.$queryRaw`SELECT current_user AS role_name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

/** Production always enforces; the flag only adds enforcement elsewhere. */
export function mustEnforceDbRole(env: {
  NODE_ENV: string;
  ENFORCE_NON_BYPASS_RLS: boolean;
}): boolean {
  return env.NODE_ENV === 'production' || env.ENFORCE_NON_BYPASS_RLS;
}

/** Longer than Prisma's connect and pool timeouts, which do not cover a silent server. */
const QUERY_TIMEOUT_MS = 20_000;

async function withDeadline(query: DbRoleQuery, timeoutMs: number): Promise<unknown> {
  const timer = new AbortController();
  const expired = delay(timeoutMs, undefined, { signal: timer.signal }).then(() => {
    throw new Error('Database role check timed out');
  });
  try {
    return await Promise.race([query(), expired]);
  } finally {
    timer.abort();
  }
}

/**
 * RLS is the tenant boundary, and Postgres silently skips it for superusers
 * and `BYPASSRLS` roles. Run before accepting traffic or jobs: returns `false`
 * when the process must not start. Failing to read the role counts as unsafe.
 * Logs the role name only (driver errors can quote the connection target).
 */
export async function checkDbRole(options: {
  query: DbRoleQuery;
  enforce: boolean;
  logger: Logger;
  timeoutMs?: number;
}): Promise<boolean> {
  const { enforce, logger } = options;
  const reject = (fields: Record<string, unknown>, message: string): boolean => {
    if (enforce) logger.fatal(fields, `${message}; refusing to start`);
    else logger.warn(fields, message);
    return !enforce;
  };

  let rows: unknown;
  try {
    rows = await withDeadline(options.query, options.timeoutMs ?? QUERY_TIMEOUT_MS);
  } catch (err: unknown) {
    return reject(
      { errName: err instanceof Error ? err.name : 'unknown' },
      'database role could not be checked',
    );
  }
  const parsed = RoleRowsSchema.safeParse(rows);
  const role = parsed.success ? parsed.data[0] : undefined;
  if (role === undefined) return reject({}, 'database role was not found in pg_roles');
  if (role.rolsuper || role.rolbypassrls) {
    return reject(
      { role: role.role_name, superuser: role.rolsuper, bypassRls: role.rolbypassrls },
      'database role bypasses row-level security (use NOSUPERUSER NOBYPASSRLS)',
    );
  }
  return true;
}
