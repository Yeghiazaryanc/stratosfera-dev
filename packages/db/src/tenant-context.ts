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

const LABEL_BY_SETTING: Readonly<Record<ContextSetting, string>> = {
  'app.current_tenant_id': 'tenantId',
  'app.current_user_id': 'userId',
};

/**
 * Runs `fn` in a single transaction where `setting` is set with
 * `set_config(..., true)` — transaction-local (equivalent to SET LOCAL), so the
 * value is discarded at COMMIT/ROLLBACK and never leaks to the next user of the
 * pooled connection. `id` is validated as a UUID here so that no caller —
 * including direct users of this function — can bypass validation.
 */
export async function runInDbContext<T>(
  client: PrismaClient,
  setting: ContextSetting,
  id: string,
  fn: TransactionFn<T>,
): Promise<T> {
  const validId = assertUuid(id, LABEL_BY_SETTING[setting]);
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config(${setting}, ${validId}, true)`;
    return fn(tx);
  });
}

/** Executes `fn` with RLS scoped to `tenantId`. */
export async function withTenantContext<T>(tenantId: string, fn: TransactionFn<T>): Promise<T> {
  return runInDbContext(prisma, 'app.current_tenant_id', tenantId, fn);
}

/** Executes `fn` with `app.current_user_id` set (e.g. listing own memberships at login). */
export async function withUserContext<T>(userId: string, fn: TransactionFn<T>): Promise<T> {
  return runInDbContext(prisma, 'app.current_user_id', userId, fn);
}
