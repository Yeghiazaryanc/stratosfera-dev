import { type SupportedCurrency, starterPriceMinor } from '../currency';
import type { PriceStatus } from '../services';
import { AUTO_SERVICE_TEMPLATES } from './data/auto-service';
import { BEAUTY_SPA_TEMPLATES } from './data/beauty-spa';
import { CATEGORIES } from './data/categories';
import { ENTERTAINMENT_TEMPLATES } from './data/entertainment';
import { HOSPITALITY_TEMPLATES } from './data/hospitality';
import { KB_TITLE_SUFFIX } from './data/labels';
import { MEDICAL_DENTAL_TEMPLATES } from './data/medical-dental';
import { INDUSTRY_PROMPTS } from './data/prompts';
import { RESTAURANT_CAFE_TEMPLATES } from './data/restaurant-cafe';
import { SPORTS_FITNESS_TEMPLATES } from './data/sports-fitness';
import {
  type CatalogLocale,
  type CatalogPrice,
  type CategoryKey,
  type IndustryCategory,
  type IndustryKey,
  IndustryKeySchema,
  type IndustryPrompt,
  type IndustryPromptKey,
  type SubTemplate,
} from './schema';

export * from './schema';
export { AUTO_SERVICE_QUALIFICATION_RULE } from './data/prompts';

/**
 * Template catalog registry: read-only lookups over the pure data in
 * `./data/*`. Completeness (every key present exactly once, valid schema,
 * clean per-locale copy) is enforced by the catalog-integrity test.
 */

export const CATEGORY_LIST: readonly IndustryCategory[] = CATEGORIES;

export const SUB_TEMPLATE_LIST: readonly SubTemplate[] = [
  ...MEDICAL_DENTAL_TEMPLATES,
  ...BEAUTY_SPA_TEMPLATES,
  ...HOSPITALITY_TEMPLATES,
  ...RESTAURANT_CAFE_TEMPLATES,
  ...SPORTS_FITNESS_TEMPLATES,
  ...ENTERTAINMENT_TEMPLATES,
  ...AUTO_SERVICE_TEMPLATES,
];

export const INDUSTRY_PROMPT_LIST: readonly IndustryPrompt[] = INDUSTRY_PROMPTS;

const SUB_TEMPLATES = new Map<IndustryKey, SubTemplate>(SUB_TEMPLATE_LIST.map((t) => [t.key, t]));
const CATEGORIES_BY_KEY = new Map<CategoryKey, IndustryCategory>(CATEGORIES.map((c) => [c.key, c]));
const PROMPTS = new Map<IndustryPromptKey, IndustryPrompt>(INDUSTRY_PROMPTS.map((p) => [p.key, p]));

function required<K, V>(map: ReadonlyMap<K, V>, key: K, what: string): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Template catalog is missing ${what} "${String(key)}"`);
  return value;
}

export function getSubTemplate(key: IndustryKey): SubTemplate {
  return required(SUB_TEMPLATES, key, 'sub-template');
}

export function getCategory(key: CategoryKey): IndustryCategory {
  return required(CATEGORIES_BY_KEY, key, 'category');
}

export function getIndustryPrompt(key: IndustryPromptKey): IndustryPrompt {
  return required(PROMPTS, key, 'industry prompt');
}

/** The shared industry prompt a sub-template runs on (via its category). */
export function promptForIndustry(key: IndustryKey): IndustryPrompt {
  return getIndustryPrompt(getCategory(getSubTemplate(key).category).promptKey);
}

/** Pre-catalog (v1) template slugs, still accepted by `POST /templates/:key/apply`. */
export const LEGACY_TEMPLATE_SLUG_ALIASES: Readonly<Record<string, IndustryKey>> = {
  'beauty-salon': 'beauty_salon',
  'dental-clinic': 'dental',
  'hotel-resort': 'hotel',
  restaurant: 'restaurant',
  'sports-club': 'gym_fitness',
  entertainment: 'entertainment_gaming',
  'auto-service-detailing': 'auto_repair_service',
};

/** Resolves a catalog key or a legacy slug; null for anything else. */
export function resolveIndustryKey(slugOrKey: string): IndustryKey | null {
  const parsed = IndustryKeySchema.safeParse(slugOrKey);
  if (parsed.success) return parsed.data;
  return Object.hasOwn(LEGACY_TEMPLATE_SLUG_ALIASES, slugOrKey)
    ? (LEGACY_TEMPLATE_SLUG_ALIASES[slugOrKey] ?? null)
    : null;
}

/**
 * LLM-facing business instructions stored in `AiConfig.systemPromptOverride`:
 * the shared industry prompt + the sub-template addendum + the greeting in the
 * chosen language. Prompt rules are never passed through the KB sanitizer.
 */
export function buildIndustryInstructions(sub: SubTemplate, locale: CatalogLocale): string {
  const rules = [...promptForIndustry(sub.key).rules, ...sub.addendum];
  const greeting = sub.locales[locale].greeting;
  return `- ${rules.join('\n- ')}\n- When greeting a new customer, use a greeting like: "${greeting}" (in the customer's language).`;
}

export interface StarterPrice {
  priceMinor: number;
  priceStatus: PriceStatus;
}

/** Catalog starter price → stored service price (AMD reference scaled to `currency`). */
export function starterServicePrice(
  price: CatalogPrice,
  currency: SupportedCurrency,
): StarterPrice {
  switch (price.kind) {
    case 'fixed':
      return { priceMinor: starterPriceMinor(price.amountAmd, currency), priceStatus: 'SET' };
    case 'free':
      return { priceMinor: 0, priceStatus: 'FREE' };
    case 'unset':
      return { priceMinor: 0, priceStatus: 'UNSET' };
  }
}

/** Stable, per-locale title of a sub-template's knowledge-base source. */
export function templateKbTitle(sub: SubTemplate, locale: CatalogLocale): string {
  return `${sub.locales[locale].name}${KB_TITLE_SUFFIX[locale]}`;
}
