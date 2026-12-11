import type { ActiveLocale } from './config';

/**
 * Deterministic number formatting for SSR-rendered UI. `Intl` output for some
 * locales (e.g. `hy-AM`) differs between Node's ICU and browser ICU builds
 * (symbols, narrow vs regular no-break spaces), which would cause hydration
 * mismatches — so grouping and currency placement are done by hand here.
 */
const SEPARATORS: Readonly<Record<ActiveLocale, { group: string; decimal: string }>> = {
  en: { group: ',', decimal: '.' },
  hy: { group: ' ', decimal: ',' },
};

export function formatNumber(locale: ActiveLocale, value: number, fractionDigits = 0): string {
  const safe = Number.isFinite(value) ? value : 0;
  const negative = safe < 0;
  const fixed = Math.abs(safe).toFixed(fractionDigits);
  const [whole = '0', fraction] = fixed.split('.');
  const { group, decimal } = SEPARATORS[locale];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const trimmedFraction = fraction?.replace(/0+$/, '') ?? '';
  return `${negative ? '-' : ''}${grouped}${trimmedFraction === '' ? '' : `${decimal}${trimmedFraction}`}`;
}

export type DisplayCurrency = 'USD' | 'AMD' | 'EUR' | 'RUB';

const SYMBOL: Readonly<Record<DisplayCurrency, { symbol: string; prefix: boolean }>> = {
  USD: { symbol: '$', prefix: true },
  EUR: { symbol: '€', prefix: true },
  AMD: { symbol: '֏', prefix: false },
  RUB: { symbol: '₽', prefix: false },
};

/** Whole-unit money, e.g. `$1,250` / `48 750 ֏`. */
export function formatMoney(
  locale: ActiveLocale,
  amount: number,
  currency: DisplayCurrency,
): string {
  const { symbol, prefix } = SYMBOL[currency];
  const value = formatNumber(locale, Math.round(amount));
  return prefix ? `${symbol}${value}` : `${value}\u00a0${symbol}`;
}

const MONTHS: Readonly<Record<ActiveLocale, readonly string[]>> = {
  en: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  hy: [
    'հունվարի',
    'փետրվարի',
    'մարտի',
    'ապրիլի',
    'մայիսի',
    'հունիսի',
    'հուլիսի',
    'օգոստոսի',
    'սեպտեմբերի',
    'հոկտեմբերի',
    'նոյեմբերի',
    'դեկտեմբերի',
  ],
};

/** `2026-12-11` → `December 11, 2026` / `2026 թ. դեկտեմբերի 11` (no Intl, SSR-stable). */
export function formatIsoDate(locale: ActiveLocale, isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) return isoDate;
  const [, year = '', month = '', day = ''] = match;
  const monthName = MONTHS[locale][Number.parseInt(month, 10) - 1];
  if (monthName === undefined) return isoDate;
  const dayNumber = String(Number.parseInt(day, 10));
  return locale === 'hy'
    ? `${year} թ. ${monthName} ${dayNumber}`
    : `${monthName} ${dayNumber}, ${year}`;
}
