import { z } from 'zod';

/**
 * Template catalog keys (dependency-free so any contract — AI config,
 * knowledge, dashboard — can reference them without import cycles).
 */

export const CATALOG_LOCALES = ['en', 'hy'] as const;
export const CatalogLocaleSchema = z.enum(CATALOG_LOCALES);
export type CatalogLocale = z.infer<typeof CatalogLocaleSchema>;

export const CATEGORY_KEYS = [
  'medical_dental',
  'beauty_spa',
  'hospitality',
  'restaurant_cafe',
  'sports_fitness',
  'entertainment_kids',
  'auto_service',
] as const;
export const CategoryKeySchema = z.enum(CATEGORY_KEYS);
export type CategoryKey = z.infer<typeof CategoryKeySchema>;

export const INDUSTRY_KEYS = [
  'medical',
  'dental',
  'beauty_salon',
  'aesthetic_laser',
  'spa_massage',
  'hotel',
  'guesthouse_resort',
  'restaurant',
  'cafe_lounge',
  'golf_sports_courts',
  'gym_fitness',
  'entertainment_gaming',
  'kids_party_center',
  'auto_repair_service',
  'auto_detailing_wrap',
] as const;
export const IndustryKeySchema = z.enum(INDUSTRY_KEYS);
export type IndustryKey = z.infer<typeof IndustryKeySchema>;

export const INDUSTRY_PROMPT_KEYS = [
  'medical_dental_prompt',
  'beauty_spa_prompt',
  'hospitality_prompt',
  'restaurant_cafe_prompt',
  'sports_fitness_prompt',
  'entertainment_center_prompt',
  'auto_service_detailing_prompt',
] as const;
export const IndustryPromptKeySchema = z.enum(INDUSTRY_PROMPT_KEYS);
export type IndustryPromptKey = z.infer<typeof IndustryPromptKeySchema>;
