import type { Prisma } from '@stratosfera/db';

export interface ManagerNotice {
  businessName: string;
  locale: 'en' | 'hy';
  /** Active OWNER / ADMIN members, deduplicated by email. */
  recipients: { userId: string; email: string }[];
}

/**
 * Workspace managers to alert (OWNER + ADMIN, active users) and the email
 * locale (workspace default language: `hy` → HY, otherwise EN). Runs inside the
 * caller's tenant-scoped TX; sending happens strictly outside it.
 */
export async function loadManagerNotice(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<ManagerNotice> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { name: true, defaultLanguage: true },
  });
  const members = await tx.tenantMember.findMany({
    where: { tenantId, role: { in: ['OWNER', 'ADMIN'] }, user: { isActive: true } },
    select: { user: { select: { id: true, email: true } } },
    orderBy: { userId: 'asc' },
  });
  const seen = new Set<string>();
  const recipients: ManagerNotice['recipients'] = [];
  for (const m of members) {
    if (seen.has(m.user.email)) continue;
    seen.add(m.user.email);
    recipients.push({ userId: m.user.id, email: m.user.email });
  }
  return {
    businessName: tenant.name,
    locale: tenant.defaultLanguage === 'hy' ? 'hy' : 'en',
    recipients,
  };
}
