import type { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '@stratosfera/shared';
import { z } from 'zod';
import { prisma } from './client';

const UuidSchema = z.uuid();

type ContextSetting = 'app.current_tenant_id' | 'app.current_user_id';

export type TransactionFn<T> = (tx: Prisma.TransactionClient) => Promise<T>;

function assertUuid(value: string, label: string): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', `Invalid ${label}`, {
      fieldErrors: { [label]: ['Must be a valid UUID'] },
    });
  }
  return parsed.data;
}

/**
 * Runs `fn` in a single transaction where `setting` is set with
 * `set_config(..., true)` — transaction-local (equivalent to SET LOCAL), so the
 * value is discarded at COMMIT/ROLLBACK and never leaks to the next user of the
 * pooled connection.
 */
export async function runInDbContext<T>(
  client: PrismaClient,
  setting: ContextSetting,
  id: string,
  fn: TransactionFn<T>,
): Promise<T> {
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config(${setting}, ${id}, true)`;
    return fn(tx);
  });
}

/** Executes `fn` with RLS scoped to `tenantId`. */
export async function withTenantContext<T>(tenantId: string, fn: TransactionFn<T>): Promise<T> {
  const id = assertUuid(tenantId, 'tenantId');
  return runInDbContext(prisma, 'app.current_tenant_id', id, fn);
}

/** Executes `fn` with `app.current_user_id` set (e.g. listing own memberships at login). */
export async function withUserContext<T>(userId: string, fn: TransactionFn<T>): Promise<T> {
  const id = assertUuid(userId, 'userId');
  return runInDbContext(prisma, 'app.current_user_id', id, fn);
}
