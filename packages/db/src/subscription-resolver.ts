import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './client';

const ResolvedRowSchema = z.object({ tenant_id: z.uuid() });

/**
 * Pre-auth Paddle webhook routing: maps a Paddle subscription id (preferred)
 * or a customer id (only when it belongs to exactly one tenant) to its tenant
 * through the narrow SECURITY DEFINER function
 * `resolve_subscription_tenant_by_paddle` (migration 0007). It returns the
 * tenant id only, so `subscriptions` keeps ENABLE + FORCE RLS for every other
 * query. Runs outside tenant context by design.
 */
export async function resolveSubscriptionTenantByPaddle(
  paddleSubscriptionId: string | null,
  paddleCustomerId: string | null,
): Promise<string | null> {
  if (paddleSubscriptionId === null && paddleCustomerId === null) return null;
  const rows = await prisma.$queryRaw<unknown[]>(
    Prisma.sql`SELECT tenant_id
      FROM resolve_subscription_tenant_by_paddle(${paddleSubscriptionId}::text, ${paddleCustomerId}::text)`,
  );
  const first = rows[0];
  if (first === undefined) return null;
  return ResolvedRowSchema.parse(first).tenant_id;
}
