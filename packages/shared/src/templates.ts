import { z } from 'zod';

/**
 * Dashboard UI locales (EN / HY). Industry template content lives exclusively
 * in the isolated, typed data catalog `./template-catalog` (one source of truth
 * for the AI prompt, services and the RAG knowledge base).
 */
export const UI_LOCALES = ['en', 'hy'] as const;
export const UiLocaleSchema = z.enum(UI_LOCALES);
export type UiLocale = z.infer<typeof UiLocaleSchema>;
