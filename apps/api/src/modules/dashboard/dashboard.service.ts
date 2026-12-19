import type { Prisma } from '@stratosfera/db';
import {
  AppError,
  type DashboardSummaryResponse,
  DashboardSummaryResponseSchema,
} from '@stratosfera/shared';
import { evaluateAllowance, getMonthlyUsage, loadSubscription } from '../billing/quota.service';
import { startOfUtcMonth } from '../shared/usage';

/** Prisma column default for `ai_configs.persona_name` — an untouched config. */
const DEFAULT_PERSONA_NAME = 'AI Assistant';

/**
 * Tenant-scoped dashboard aggregates. Runs inside the caller's single
 * `withTenantContext` transaction; every query also filters `tenantId`
 * explicitly (defense in depth on top of RLS).
 */
export async function getDashboardSummary(
  tx: Prisma.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<DashboardSummaryResponse> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { currency: true },
  });
  if (tenant === null) throw new AppError('NOT_FOUND', 'Workspace not found');
  const monthStart = startOfUtcMonth(now);

  const aiConfig = await tx.aiConfig.findUnique({
    where: { tenantId },
    select: { personaName: true, systemPromptOverride: true },
  });

  const services = await tx.service.aggregate({
    where: { tenantId, isActive: true },
    _count: { _all: true },
  });
  // Only real prices: FREE / not-yet-priced (UNSET) services would drag the
  // average to 0. No SET service → `_avg` is null → `averageServicePriceMinor: null`.
  const pricedServices = await tx.service.aggregate({
    where: { tenantId, isActive: true, currency: tenant.currency, priceStatus: 'SET' },
    _avg: { priceMinor: true },
  });

  const knowledgeSourcesReady = await tx.knowledgeSource.count({
    where: { tenantId, status: 'READY' },
  });
  const knowledgeChunksCount = await tx.knowledgeChunk.count({
    where: { tenantId, source: { status: 'READY' } },
  });

  const sandboxSessionsCount = await tx.conversation.count({
    where: { tenantId, isSandbox: true },
  });
  const sandboxMessagesCount = await tx.message.count({
    where: { tenantId, conversation: { isSandbox: true } },
  });

  const confirmedThisMonth = {
    tenantId,
    status: 'CONFIRMED',
    createdAt: { gte: monthStart },
  } as const;
  const bookingsTotal = await tx.booking.count({ where: confirmedThisMonth });
  const bookingsAfterHours = await tx.booking.count({
    where: { ...confirmedThisMonth, isAfterHoursBooking: true },
  });
  const revenue = await tx.booking.aggregate({
    where: { ...confirmedThisMonth, currency: tenant.currency },
    _sum: { estimatedValueMinor: true },
  });

  // Billable AI / voice replies + plan: the same quota service as /billing and
  // the AI reply worker, so the dashboard meter matches what is enforced.
  const subscription = await loadSubscription(tx, tenantId, now);
  const allowance = evaluateAllowance(subscription, await getMonthlyUsage(tx, tenantId, now), now);

  const connected = await tx.channelConnection.findMany({
    where: { tenantId, status: 'CONNECTED' },
    select: { type: true },
    distinct: ['type'],
  });
  const connectedTypes = new Set(connected.map((c) => c.type));

  const servicesCount = services._count._all;
  const avg = pricedServices._avg.priceMinor;

  return DashboardSummaryResponseSchema.parse({
    aiActive: aiConfig !== null,
    servicesCount,
    averageServicePriceMinor: avg === null ? null : Math.round(avg),
    currency: tenant.currency,
    knowledgeSourcesReady,
    knowledgeChunksCount,
    sandboxSessionsCount,
    sandboxMessagesCount,
    bookings: {
      totalThisMonth: bookingsTotal,
      afterHoursThisMonth: bookingsAfterHours,
      estimatedRevenueMinor: revenue._sum.estimatedValueMinor ?? 0,
    },
    usage: {
      messagesUsedThisMonth: allowance.used,
      messagesLimit: allowance.limit,
      planTier: allowance.plan,
      voiceRepliesUsedThisMonth: allowance.voiceUsed,
      voiceRepliesLimit: allowance.voiceLimit,
    },
    subscription: {
      status: allowance.status,
      trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      aiPausedReason: allowance.reason,
    },
    channels: {
      googleCalendarConnected: connectedTypes.has('GOOGLE_CALENDAR'),
      whatsappConnected: connectedTypes.has('WHATSAPP'),
      instagramConnected: connectedTypes.has('INSTAGRAM'),
    },
    onboarding: {
      hasAiConfig:
        aiConfig !== null &&
        (aiConfig.personaName !== DEFAULT_PERSONA_NAME || aiConfig.systemPromptOverride !== null),
      hasServices: servicesCount > 0,
      hasKnowledge: knowledgeSourcesReady > 0,
      hasTestedSandbox: sandboxMessagesCount > 0,
    },
    generatedAt: now.toISOString(),
  });
}
