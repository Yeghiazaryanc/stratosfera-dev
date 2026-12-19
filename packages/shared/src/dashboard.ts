import { z } from 'zod';
import { AiPauseReasonSchema, SubscriptionStatusSchema } from './billing';
import { SupportedCurrencySchema } from './currency';
import { PlanTierSchema } from './plans';
import { IndustryTemplateSlugSchema, UiLocaleSchema } from './templates';

const Count = z.number().int().min(0);

export const DashboardSummaryResponseSchema = z.object({
  aiActive: z.boolean(),
  servicesCount: Count,
  /** Average active-service price in minor units of `currency`; null without services. */
  averageServicePriceMinor: z.number().int().min(0).nullable(),
  currency: SupportedCurrencySchema,
  knowledgeSourcesReady: Count,
  knowledgeChunksCount: Count,
  sandboxSessionsCount: Count,
  sandboxMessagesCount: Count,
  bookings: z.object({
    totalThisMonth: Count,
    afterHoursThisMonth: Count,
    /** Sum of CONFIRMED bookings' `estimatedValueMinor` this month (tenant currency). */
    estimatedRevenueMinor: z.number().int().min(0),
  }),
  usage: z.object({
    messagesUsedThisMonth: Count,
    messagesLimit: Count,
    planTier: PlanTierSchema,
    voiceRepliesUsedThisMonth: Count,
    voiceRepliesLimit: Count,
  }),
  /** Same source as `GET /billing` (quota service); drives the dashboard banner. */
  subscription: z.object({
    status: SubscriptionStatusSchema,
    trialEndsAt: z.iso.datetime({ offset: true }).nullable(),
    cancelAtPeriodEnd: z.boolean(),
    aiPausedReason: AiPauseReasonSchema.nullable(),
  }),
  channels: z.object({
    googleCalendarConnected: z.boolean(),
    whatsappConnected: z.boolean(),
    instagramConnected: z.boolean(),
  }),
  onboarding: z.object({
    hasAiConfig: z.boolean(),
    hasServices: z.boolean(),
    hasKnowledge: z.boolean(),
    hasTestedSandbox: z.boolean(),
  }),
  generatedAt: z.string(),
});
export type DashboardSummaryResponse = z.infer<typeof DashboardSummaryResponseSchema>;

export const IndustryTemplateSummarySchema = z.object({
  slug: IndustryTemplateSlugSchema,
  name: z.string(),
  description: z.string(),
  personaName: z.string(),
  servicesCount: Count,
  faqCount: Count,
  sampleServices: z.array(
    z.object({
      name: z.string(),
      /** Minor units of `currency` (the requesting workspace's currency). */
      priceMinor: Count,
      currency: SupportedCurrencySchema,
      durationMinutes: Count,
    }),
  ),
});
export type IndustryTemplateSummary = z.infer<typeof IndustryTemplateSummarySchema>;

export const IndustryTemplateListResponseSchema = z.object({
  items: z.array(IndustryTemplateSummarySchema),
});
export type IndustryTemplateListResponse = z.infer<typeof IndustryTemplateListResponseSchema>;

export const ListTemplatesQuerySchema = z.object({
  locale: UiLocaleSchema.default('en'),
});

export const TemplateSlugParamsSchema = z.object({ slug: IndustryTemplateSlugSchema });

export const TEMPLATE_APPLY_MODES = ['merge', 'replace'] as const;
export const TemplateApplyModeSchema = z.enum(TEMPLATE_APPLY_MODES);
export type TemplateApplyMode = z.infer<typeof TemplateApplyModeSchema>;

export const ApplyTemplateRequestSchema = z.object({
  mode: TemplateApplyModeSchema,
  locale: UiLocaleSchema.optional(),
});
export type ApplyTemplateRequest = z.infer<typeof ApplyTemplateRequestSchema>;

export const ApplyTemplateResponseSchema = z.object({
  appliedSlug: IndustryTemplateSlugSchema,
  /** Active services in the workspace after applying. */
  servicesCount: Count,
  servicesCreated: Count,
  servicesDeactivated: Count,
  knowledgeSourceId: z.uuid(),
  chunksCreated: Count,
});
export type ApplyTemplateResponse = z.infer<typeof ApplyTemplateResponseSchema>;
