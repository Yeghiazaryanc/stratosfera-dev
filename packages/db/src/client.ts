import { PrismaClient } from '@prisma/client';
import { PostgresUrlSchema, parseEnv } from '@stratosfera/shared';
import { z } from 'zod';

const DbEnvSchema = z.object({
  DATABASE_URL: PostgresUrlSchema,
});

function createPrismaClient(): PrismaClient {
  const env = parseEnv(DbEnvSchema);
  return new PrismaClient({
    datasources: { db: { url: env.DATABASE_URL } },
    // Query-level logging is owned by the API's Pino logger; Prisma itself
    // only surfaces errors/warnings through the returned error objects.
    log: [],
  });
}

const globalForPrisma = globalThis as typeof globalThis & {
  __stratosferaPrisma?: PrismaClient;
};

/**
 * Process-wide PrismaClient singleton (survives hot-reload in dev).
 * Connects as `stratosfera_app` (NOSUPERUSER, NOBYPASSRLS): every
 * tenant-scoped query MUST run through `withTenantContext`.
 */
export const prisma: PrismaClient = (globalForPrisma.__stratosferaPrisma ??= createPrismaClient());

/** Closes the connection pool. Call once during graceful shutdown. */
export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}

/** Lightweight connectivity probe for readiness checks. */
export async function pingDatabase(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
