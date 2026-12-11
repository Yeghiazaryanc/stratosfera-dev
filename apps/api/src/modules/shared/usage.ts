import type { Prisma } from '@stratosfera/db';

export function startOfUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Total prompt + completion tokens consumed this UTC calendar month. */
export async function monthTokensUsed(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<number> {
  const agg = await tx.aiUsageLog.aggregate({
    where: { tenantId, createdAt: { gte: startOfUtcMonth(now) } },
    _sum: { promptTokens: true, completionTokens: true },
  });
  return (agg._sum.promptTokens ?? 0) + (agg._sum.completionTokens ?? 0);
}
