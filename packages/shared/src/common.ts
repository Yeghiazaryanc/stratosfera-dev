import { z } from 'zod';

export const LANGUAGE_CODES = ['hy', 'ru', 'en'] as const;
export const LanguageCodeSchema = z.enum(LANGUAGE_CODES);
export type LanguageCode = z.infer<typeof LanguageCodeSchema>;

export const LANGUAGE_LABELS: Readonly<Record<LanguageCode, string>> = {
  hy: 'Armenian (Հայերեն)',
  ru: 'Russian (Русский)',
  en: 'English',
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
