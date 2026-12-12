import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './client';

const ResolvedRowSchema = z.object({
  tenant_id: z.uuid(),
  connection_id: z.uuid(),
  status: z.enum(['DISCONNECTED', 'CONNECTED', 'TOKEN_EXPIRED', 'ERROR', 'REVOKED']),
});

export type ResolvableChannelType = 'WHATSAPP' | 'INSTAGRAM';

export interface ResolvedChannelConnection {
  tenantId: string;
  connectionId: string;
  status: z.infer<typeof ResolvedRowSchema>['status'];
}

/**
 * Pre-auth webhook routing: maps a Meta `(channel, external account id)` to its
 * tenant through the narrow SECURITY DEFINER function
 * `resolve_channel_connection_tenant` (migration 0006). It returns ids and the
 * status only — never credentials — so `channel_connections` keeps
 * ENABLE + FORCE RLS for every other query. Runs outside tenant context by design.
 */
export async function resolveChannelConnectionTenant(
  channelType: ResolvableChannelType,
  externalAccountId: string,
): Promise<ResolvedChannelConnection | null> {
  const rows = await prisma.$queryRaw<unknown[]>(
    Prisma.sql`SELECT tenant_id, connection_id, status::text AS status
      FROM resolve_channel_connection_tenant(${channelType}::"ChannelType", ${externalAccountId})`,
  );
  const first = rows[0];
  if (first === undefined) return null;
  const row = ResolvedRowSchema.parse(first);
  return { tenantId: row.tenant_id, connectionId: row.connection_id, status: row.status };
}
