'use client';

import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  type ActiveLocale,
  LOCALE_COOKIE_MAX_AGE_SEC,
  LOCALE_COOKIE_NAME,
  getLocaleDirection,
  intlLocale,
} from './config';
import { type Dictionary, getDictionary } from './dictionaries';

interface I18nContextValue {
  locale: ActiveLocale;
  /** BCP-47 tag for `Intl` formatters. */
  intl: string;
  t: Dictionary;
  setLocale: (locale: ActiveLocale) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

/**
 * Locale state seeded from the server-read cookie, so the first client render
 * matches the SSR markup exactly (no hydration mismatch, no flicker).
 */
export function I18nProvider({
  initialLocale,
  children,
}: {
  initialLocale: ActiveLocale;
  children: ReactNode;
}) {
  const [locale, setLocaleState] = useState<ActiveLocale>(initialLocale);

  const setLocale = useCallback((next: ActiveLocale) => {
    const secure = window.location.protocol === 'https:' ? '; secure' : '';
    document.cookie = `${LOCALE_COOKIE_NAME}=${next}; path=/; max-age=${String(LOCALE_COOKIE_MAX_AGE_SEC)}; samesite=lax${secure}`;
    document.documentElement.lang = next;
    document.documentElement.dir = getLocaleDirection(next);
    setLocaleState(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, intl: intlLocale(locale), t: getDictionary(locale), setLocale }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx === null) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}
