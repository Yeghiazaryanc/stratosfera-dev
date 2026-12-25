import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './client';

const DueRowSchema = z.object({ tenant_id: z.uuid(), conversation_id: z.uuid() });

export interface DueAiTurn {
  tenantId: string;
  conversationId: string;
}

/**
 * Conversations whose pending AI turn is due, oldest first (capped at 200 in
 * SQL), through the narrow SECURITY DEFINER function `list_due_ai_turns`
 * (migration 0012). Returns ids only, so `conversations` keeps ENABLE + FORCE
 * RLS. Runs outside tenant context by design; the caller re-checks and claims
 * every row inside `withTenantContext`.
 */
export async function listDueAiTurns(limit: number): Promise<DueAiTurn[]> {
  const rows = await prisma.$queryRaw<unknown[]>(
    Prisma.sql`SELECT tenant_id, conversation_id FROM list_due_ai_turns(${limit}::int)`,
  );
  return rows.map((row) => {
    const parsed = DueRowSchema.parse(row);
    return { tenantId: parsed.tenant_id, conversationId: parsed.conversation_id };
  });
}
