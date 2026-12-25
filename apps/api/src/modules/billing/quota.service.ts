import type { Prisma, SubscriptionRow } from '@stratosfera/db';
import {
  type AiPauseReason,
  PLAN_TIERS,
  type PlanTier,
  QUOTA_WARNING_RATIO,
  type SubscriptionStatus,
  TRIAL_PLAN_TIER,
  computeTrialEndsAt,
  usagePeriodKey,
} from '@stratosfera/shared';
import { z } from 'zod';
import { startOfUtcMonth } from '../shared/usage';

/**
 * Single source of truth for plan entitlements and monthly metering. The
 * dashboard summary, `GET /billing` and the omnichannel AI reply worker all go
 * through this module, so the numbers they show / enforce always match.
 *
 * Metering window: the UTC calendar month. Billable units are non-sandbox
 * `senderType = 'AI'` messages; voice units are those with `isVoiceReply`.
 */

export type QuotaAlertLevel = '80' | '100';

const MonthlyUsageRowSchema = z.object({
  aiReplies: z.number().int().nonnegative(),
  voiceReplies: z.number().int().nonnegative(),
});

export type MonthlyUsage = z.infer<typeof MonthlyUsageRowSchema>;

export interface AiReplyAllowance {
  allowed: boolean;
  reason: AiPauseReason | null;
  plan: PlanTier;
  /** Effective status (an elapsed trial is `EXPIRED`). */
  status: SubscriptionStatus;
  used: number;
  limit: number;
  /** Live voice replies: VIP plan, under the monthly cap, AI reply allowed. */
  voiceAllowed: boolean;
  voiceUsed: number;
  voiceLimit: number;
  /** `YYYY-MM` metering period. */
  period: string;
  /** Alert level reached by the current usage (`null` below 80 %). */
  alert: QuotaAlertLevel | null;
}

/** An elapsed trial is reported (and enforced) as `EXPIRED`. */
export function effectiveStatus(
  sub: { status: SubscriptionStatus; trialEndsAt: Date | null },
  now: Date,
): SubscriptionStatus {
  if (sub.status === 'TRIALING' && sub.trialEndsAt !== null && sub.trialEndsAt <= now) {
    return 'EXPIRED';
  }
  return sub.status;
}

/** Only a running trial or an active paid subscription may send AI replies. */
export function isEntitled(status: SubscriptionStatus): boolean {
  return status === 'TRIALING' || status === 'ACTIVE';
}

/** Highest alert threshold reached by `used` (`limit = 0` never alerts). */
export function alertLevelFor(used: number, limit: number): QuotaAlertLevel | null {
  if (limit <= 0) return null;
  if (used >= limit) return '100';
  if (used >= Math.ceil(limit * QUOTA_WARNING_RATIO)) return '80';
  return null;
}

/** Pure entitlement decision (unit-tested without a database). */
export function evaluateAllowance(
  sub: { plan: PlanTier; status: SubscriptionStatus; trialEndsAt: Date | null },
  usage: MonthlyUsage,
  now: Date,
): AiReplyAllowance {
  const tier = PLAN_TIERS[sub.plan];
  const status = effectiveStatus(sub, now);
  const limit = tier.aiRepliesPerMonth;
  const voiceLimit = tier.voiceRepliesPerMonth;
  let reason: AiPauseReason | null = null;
  if (!isEntitled(status)) reason = 'subscription_inactive';
  else if (usage.aiReplies >= limit) reason = 'quota_exceeded';
  const allowed = reason === null;
  return {
    allowed,
    reason,
    plan: sub.plan,
    status,
    used: usage.aiReplies,
    limit,
    voiceAllowed: allowed && voiceLimit > 0 && usage.voiceReplies < voiceLimit,
    voiceUsed: usage.voiceReplies,
    voiceLimit,
    period: usagePeriodKey(now),
    alert: alertLevelFor(usage.aiReplies, limit),
  };
}

/**
 * The tenant's subscription row. Registration and migration 0007 create it;
 * a missing row (defensive) is created as a fresh trial, race-free via
 * `ON CONFLICT DO NOTHING`. Must run inside the caller's tenant transaction.
 */
export async function loadSubscription(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<SubscriptionRow> {
  const existing = await tx.subscription.findUnique({ where: { tenantId } });
  if (existing !== null) return existing;
  await tx.subscription.createMany({
    data: [
      {
        tenantId,
        plan: TRIAL_PLAN_TIER,
        status: 'TRIALING',
        trialEndsAt: computeTrialEndsAt(now),
      },
    ],
    skipDuplicates: true,
  });
  return tx.subscription.findUniqueOrThrow({ where: { tenantId } });
}

/** Billable AI / voice replies on real customer channels this UTC month (sandbox is free). */
export async function getMonthlyUsage(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<MonthlyUsage> {
  // `sender_type = 'AI'` has to be a literal: Prisma binds enums as a runtime
  // cast, which keeps Postgres from using messages_tenant_id_created_at_ai_idx.
  // `created_at` is a UTC timestamp without time zone.
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT COUNT(*)::int AS "aiReplies",
           (COUNT(*) FILTER (WHERE m.is_voice_reply))::int AS "voiceReplies"
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE m.tenant_id = ${tenantId}::uuid
       AND m.sender_type = 'AI'
       AND m.created_at >= (${startOfUtcMonth(now).toISOString()}::timestamptz AT TIME ZONE 'UTC')
       AND NOT c.is_sandbox`;
  return MonthlyUsageRowSchema.parse(rows[0]);
}

export async function checkAiReplyAllowance(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<AiReplyAllowance> {
  const sub = await loadSubscription(tx, tenantId, now);
  const usage = await getMonthlyUsage(tx, tenantId, now);
  return evaluateAllowance(sub, usage, now);
}

/**
 * Claims the once-per-period quota alert. A conditional UPDATE makes it
 * race-free: exactly one caller per `(tenant, level, period)` gets `true`.
 * `NULL` must be matched explicitly — SQL `col <> 'x'` is never true for NULL,
 * so `{ not: period }` alone would suppress the very first alert forever.
 */
export async function claimQuotaAlert(
  tx: Prisma.TransactionClient,
  tenantId: string,
  level: QuotaAlertLevel,
  period: string,
): Promise<boolean> {
  const result =
    level === '80'
      ? await tx.subscription.updateMany({
          where: {
            tenantId,
            OR: [{ quotaAlert80Period: null }, { quotaAlert80Period: { not: period } }],
          },
          data: { quotaAlert80Period: period },
        })
      : await tx.subscription.updateMany({
          where: {
            tenantId,
            OR: [{ quotaAlert100Period: null }, { quotaAlert100Period: { not: period } }],
          },
          data: { quotaAlert100Period: period },
        });
  return result.count === 1;
}
