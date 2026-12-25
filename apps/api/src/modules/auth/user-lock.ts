import type { Prisma } from '@stratosfera/db';
import { z } from 'zod';

const LockedUserRowSchema = z.object({ passwordHash: z.string(), isActive: z.boolean() });
export type LockedUser = z.infer<typeof LockedUserRowSchema>;

/**
 * Serializes everything that issues or revokes a user's sessions (login,
 * refresh, logout, password reset). Without it, a refresh in flight can insert
 * a token that a concurrent "revoke all" does not see yet.
 *
 * Lock order is always `users` first, then `refresh_tokens`. `NO KEY UPDATE` is
 * the lock a password change takes anyway, and it does not block foreign keys.
 * Read the tokens only AFTER this returns: they may have changed while waiting.
 */
export async function lockUserSessions(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<LockedUser | null> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT password_hash AS "passwordHash", is_active AS "isActive"
    FROM users
    WHERE id = ${userId}::uuid
    FOR NO KEY UPDATE`;
  return LockedUserRowSchema.array().max(1).parse(rows)[0] ?? null;
}
