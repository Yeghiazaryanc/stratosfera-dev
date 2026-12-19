import { z } from 'zod';

export const CATEGORY_MAX_LENGTH = 60;

/** Display form: trimmed, NFC, inner whitespace collapsed (`null` when blank). */
export function normalizeCategory(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return cleaned === '' ? null : cleaned;
}

/**
 * Comparison key shared by services, resources and Google Calendar
 * `[Category]` tags: the display form, case-folded with Unicode rules, so
 * `[ massage ]`, `Massage` and `MASSAGE` all match.
 */
export function categoryKey(value: string | null | undefined): string | null {
  const display = normalizeCategory(value);
  return display === null ? null : display.toLocaleLowerCase('und');
}

/** Optional category input: blank → `null`, otherwise 1..60 visible characters. */
export const CategoryInputSchema = z
  .string()
  .max(CATEGORY_MAX_LENGTH * 2)
  .nullable()
  .transform((v) => normalizeCategory(v))
  .pipe(
    z
      .string()
      .max(CATEGORY_MAX_LENGTH, { error: `Maximum ${String(CATEGORY_MAX_LENGTH)} characters` })
      .refine((v) => !/[[\]]/.test(v), { error: 'Square brackets are not allowed' })
      .nullable(),
  );
