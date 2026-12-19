import type { CatalogLocale } from '../schema';

/** Suffix of the template knowledge-base source title, per language. */
export const KB_TITLE_SUFFIX: Readonly<Record<CatalogLocale, string>> = {
  en: ' — Starter knowledge base',
  hy: ' — Գիտելիքների բազա',
};
