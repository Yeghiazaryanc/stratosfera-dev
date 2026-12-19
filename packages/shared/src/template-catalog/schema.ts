import { z } from 'zod';
import { ToneOfVoiceSchema } from '../ai-config';
import { BookingModeSchema } from '../bookings';
import { BusinessHoursSchema } from '../business-hours';
import { KbDocumentSchema } from '../kb-document';
import { CategoryKeySchema, IndustryKeySchema, IndustryPromptKeySchema } from './keys';

/**
 * Template catalog contract: 7 categories → 15 sub-templates (`industry_key`)
 * + 7 shared industry prompts. Schemas and keys only — all copy lives in
 * `./data/*` (pure data, swapped for the client's final copy without code changes).
 */

export * from './keys';

const Text = z.string().trim().min(1);
const Localized = z.object({ en: Text, hy: Text });

/** Starter price: fixed AMD reference (scaled to the workspace currency), free, or unfilled. */
export const CatalogPriceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), amountAmd: z.number().int().min(1).max(100_000_000) }),
  z.object({ kind: z.literal('free') }),
  z.object({ kind: z.literal('unset') }),
]);
export type CatalogPrice = z.infer<typeof CatalogPriceSchema>;

export const CatalogServiceSchema = z.object({
  name: Text.max(120),
  /** Short qualifier from the client copy (capacity, "per tooth", …); omitted when none. */
  description: Text.max(1000).optional(),
  durationMinutes: z.number().int().min(5).max(1440),
  price: CatalogPriceSchema,
});
export type CatalogService = z.infer<typeof CatalogServiceSchema>;

/** Everything customer-facing of one sub-template in ONE language. */
export const SubTemplateLocaleSchema = z.object({
  name: Text.max(80),
  description: Text.max(300),
  personaName: Text.max(60),
  greeting: Text.max(300),
  fallbackMessage: Text.max(500),
  /** Bookable services only; add-ons / passes / inventory notes live in the KB document. */
  services: z.array(CatalogServiceSchema).min(3).max(16),
  kb: KbDocumentSchema,
});
export type SubTemplateLocale = z.infer<typeof SubTemplateLocaleSchema>;

export const SubTemplateSchema = z.object({
  key: IndustryKeySchema,
  category: CategoryKeySchema,
  toneOfVoice: ToneOfVoiceSchema,
  businessHours: BusinessHoursSchema,
  /** Optional engine settings applied with the template (unset → keep current). */
  bookingMode: BookingModeSchema.optional(),
  visionEnabled: z.boolean().optional(),
  /** Sub-template-specific AI rules (English, LLM-facing), appended to the industry prompt. */
  addendum: z.array(Text.max(600)).max(10),
  locales: z.object({ en: SubTemplateLocaleSchema, hy: SubTemplateLocaleSchema }),
});
export type SubTemplate = z.infer<typeof SubTemplateSchema>;

export const IndustryCategorySchema = z.object({
  key: CategoryKeySchema,
  promptKey: IndustryPromptKeySchema,
  industryKeys: z.array(IndustryKeySchema).min(2).max(3),
  name: Localized,
  description: Localized,
});
export type IndustryCategory = z.infer<typeof IndustryCategorySchema>;

/** Shared industry prompt (English, LLM-facing; the AI mirrors the customer's language). */
export const IndustryPromptSchema = z.object({
  key: IndustryPromptKeySchema,
  rules: z.array(Text.max(800)).min(2).max(15),
});
export type IndustryPrompt = z.infer<typeof IndustryPromptSchema>;
