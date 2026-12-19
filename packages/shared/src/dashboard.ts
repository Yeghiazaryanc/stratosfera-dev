import { z } from 'zod';
import { AiPauseReasonSchema, SubscriptionStatusSchema } from './billing';
import { SupportedCurrencySchema } from './currency';
import { PlanTierSchema } from './plans';
import { BookingModeSchema } from './bookings';
import { PriceStatusSchema } from './services';
import { CatalogLocaleSchema, CategoryKeySchema, IndustryKeySchema } from './template-catalog/keys';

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

// ------------------------------------------------------------------
// Industry template catalog (7 categories → 15 sub-templates)
// ------------------------------------------------------------------

export const TemplateCatalogServiceSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: Count,
  priceStatus: PriceStatusSchema,
  /** Minor units of `currency`; null while the price is not filled in (`UNSET`). */
  priceMinor: Count.nullable(),
  currency: SupportedCurrencySchema,
});
export type TemplateCatalogService = z.infer<typeof TemplateCatalogServiceSchema>;

export const SubTemplateSummarySchema = z.object({
  key: IndustryKeySchema,
  name: z.string(),
  description: z.string(),
  personaName: z.string(),
  greeting: z.string(),
  bookingMode: BookingModeSchema.nullable(),
  services: z.array(TemplateCatalogServiceSchema),
  /** Knowledge-base lines the AI will read right after applying. */
  kbVisibleLines: Count,
  /** Lines hidden until filled in (placeholders) or enabled (promotions). */
  kbHiddenLines: Count,
  promoCount: Count,
});
export type SubTemplateSummary = z.infer<typeof SubTemplateSummarySchema>;

export const TemplateCategorySummarySchema = z.object({
  key: CategoryKeySchema,
  name: z.string(),
  description: z.string(),
  subTemplates: z.array(SubTemplateSummarySchema),
});
export type TemplateCategorySummary = z.infer<typeof TemplateCategorySummarySchema>;

export const TemplateCatalogResponseSchema = z.object({
  locale: CatalogLocaleSchema,
  categories: z.array(TemplateCategorySummarySchema),
  appliedTemplateKey: IndustryKeySchema.nullable(),
  appliedTemplateLocale: CatalogLocaleSchema.nullable(),
});
export type TemplateCatalogResponse = z.infer<typeof TemplateCatalogResponseSchema>;

/** `locale` omitted → derived from the workspace default language. */
export const TemplateCatalogQuerySchema = z.object({
  locale: CatalogLocaleSchema.optional(),
});

/** Catalog key (`dental`) or a legacy v1 slug (`dental-clinic`); resolved server-side. */
export const TemplateKeyParamsSchema = z.object({
  key: z.string().regex(/^[a-z][a-z_-]{1,39}$/),
});

export const TEMPLATE_APPLY_MODES = ['merge', 'replace'] as const;
export const TemplateApplyModeSchema = z.enum(TEMPLATE_APPLY_MODES);
export type TemplateApplyMode = z.infer<typeof TemplateApplyModeSchema>;

export const ApplyTemplateRequestSchema = z.object({
  mode: TemplateApplyModeSchema,
  /** Content language (strictly one); omitted → derived from the workspace default language. */
  locale: CatalogLocaleSchema.optional(),
});
export type ApplyTemplateRequest = z.infer<typeof ApplyTemplateRequestSchema>;

export const ApplyTemplateResponseSchema = z.object({
  industryKey: IndustryKeySchema,
  locale: CatalogLocaleSchema,
  /** Active services in the workspace after applying. */
  servicesCount: Count,
  servicesCreated: Count,
  servicesDeactivated: Count,
  knowledgeSourceId: z.uuid(),
  chunksCreated: Count,
  /** Template KB lines withheld from the AI (unfilled placeholders, disabled promotions). */
  hiddenLines: Count,
  /** Merge mode kept the owner-edited knowledge document for this template + language. */
  knowledgePreserved: z.boolean(),
});
export type ApplyTemplateResponse = z.infer<typeof ApplyTemplateResponseSchema>;
