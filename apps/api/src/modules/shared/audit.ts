import type { Prisma } from '@stratosfera/db';

export interface AuditEntry {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Prisma.InputJsonObject;
  correlationId: string;
}

/** Appends an audit row; must run inside the caller's tenant transaction. */
export async function writeAudit(tx: Prisma.TransactionClient, entry: AuditEntry): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenantId: entry.tenantId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      metadata: entry.metadata ?? {},
      correlationId: entry.correlationId,
    },
  });
}

/** Names of the fields present in a PATCH body (values are never logged). */
export function changedKeys(patch: object): string[] {
  return Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k);
}
