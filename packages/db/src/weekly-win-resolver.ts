import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './client';

const CandidateRowSchema = z.object({ tenant_id: z.uuid(), timezone: z.string().min(1) });

export interface WeeklyWinCandidate {
  tenantId: string;
  timezone: string;
}

/**
 * Hourly Weekly Win tick: active workspaces that did not opt out, through the
 * narrow SECURITY DEFINER function `list_weekly_win_candidates` (migration
 * 0010). Returns ids + IANA timezone only, so `tenants` keeps ENABLE + FORCE
 * RLS for every other query. Runs outside tenant context by design.
 */
export async function listWeeklyWinCandidates(): Promise<WeeklyWinCandidate[]> {
  const rows = await prisma.$queryRaw<unknown[]>(
    Prisma.sql`SELECT tenant_id, timezone FROM list_weekly_win_candidates()`,
  );
  return rows.map((row) => {
    const parsed = CandidateRowSchema.parse(row);
    return { tenantId: parsed.tenant_id, timezone: parsed.timezone };
  });
}
