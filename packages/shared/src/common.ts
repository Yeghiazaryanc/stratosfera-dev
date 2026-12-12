import { z } from 'zod';

export const LANGUAGE_CODES = ['hy', 'ru', 'en'] as const;
export const LanguageCodeSchema = z.enum(LANGUAGE_CODES);
export type LanguageCode = z.infer<typeof LanguageCodeSchema>;

export const LANGUAGE_LABELS: Readonly<Record<LanguageCode, string>> = {
  hy: 'Armenian (Հայերեն)',
  ru: 'Russian (Русский)',
  en: 'English',
};

/**
 * Languages the AI administrator can converse in (Sprint 2C). Distinct from
 * `LanguageCode` (detection + templated outbound texts: HY / RU / EN) and from
 * the dashboard UI locales (`UiLocale`: EN / HY).
 */
export const SUPPORTED_AI_LANGUAGES = [
  'hy',
  'en',
  'ru',
  'de',
  'fr',
  'it',
  'ar',
  'es',
  'pt',
] as const;
export const AiLanguageSchema = z.enum(SUPPORTED_AI_LANGUAGES);
export type AiLanguage = z.infer<typeof AiLanguageSchema>;

export const AI_LANGUAGE_LABELS: Readonly<Record<AiLanguage, string>> = {
  hy: 'Armenian (Հայերեն)',
  en: 'English',
  ru: 'Russian (Русский)',
  de: 'German (Deutsch)',
  fr: 'French (Français)',
  it: 'Italian (Italiano)',
  ar: 'Arabic (العربية)',
  es: 'Spanish (Español)',
  pt: 'Portuguese (Português)',
};

export const UuidSchema = z.uuid();

export const IdParamsSchema = z.object({ id: UuidSchema });
export type IdParams = z.infer<typeof IdParamsSchema>;

export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

/** Rejects PATCH bodies that carry no fields. */
export function nonEmptyPatch<T extends z.ZodObject>(schema: T) {
  return schema.refine((value) => Object.values(value).some((v) => v !== undefined), {
    error: 'At least one field must be provided',
  });
}
