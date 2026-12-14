import { UI_LOCALE_COOKIE } from '@stratosfera/shared';

/**
 * UI locale configuration. `en` and `hy` are live; the planned locales are
 * reserved so routing, cookies and RTL handling already account for them.
 */
export const ACTIVE_LOCALES = ['en', 'hy'] as const;
export type ActiveLocale = (typeof ACTIVE_LOCALES)[number];

export const PLANNED_LOCALES = ['fr', 'de', 'es', 'pt', 'ar'] as const;
export type PlannedLocale = (typeof PLANNED_LOCALES)[number];

export const RTL_LOCALES = new Set<string>(['ar']);

export const LOCALE_COOKIE_NAME = UI_LOCALE_COOKIE;
export const LOCALE_COOKIE_MAX_AGE_SEC = 31_536_000;
export const DEFAULT_LOCALE: ActiveLocale = 'en';

/** Native names shown in the locale switcher. */
export const LOCALE_LABELS: Readonly<Record<ActiveLocale, { short: string; native: string }>> = {
  en: { short: 'EN', native: 'English' },
  hy: { short: 'HY', native: 'Հայերեն' },
};

export function isActiveLocale(value: string): value is ActiveLocale {
  return (ACTIVE_LOCALES as readonly string[]).includes(value);
}

/** Any unknown / missing / planned-but-inactive value falls back to the default. */
export function parseLocale(value: string | undefined): ActiveLocale {
  if (value === undefined) return DEFAULT_LOCALE;
  const normalized = value.trim().toLowerCase();
  return isActiveLocale(normalized) ? normalized : DEFAULT_LOCALE;
}

export function getLocaleDirection(locale: string): 'ltr' | 'rtl' {
  return RTL_LOCALES.has(locale.trim().toLowerCase()) ? 'rtl' : 'ltr';
}

/** BCP-47 tag for `Intl` formatters. */
export function intlLocale(locale: ActiveLocale): string {
  return locale === 'hy' ? 'hy-AM' : 'en-US';
}
