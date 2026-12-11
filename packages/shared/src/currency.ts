import { z } from 'zod';

/**
 * Minor-unit exponent per supported ISO 4217 currency. Prices are always stored
 * and computed as integers in minor units — never as floating-point numbers.
 */
export const CURRENCY_DECIMALS = {
  AMD: 0,
  USD: 2,
  EUR: 2,
  RUB: 2,
} as const satisfies Readonly<Record<string, number>>;

export type SupportedCurrency = keyof typeof CURRENCY_DECIMALS;

export const SUPPORTED_CURRENCIES = [
  'AMD',
  'USD',
  'EUR',
  'RUB',
] as const satisfies readonly SupportedCurrency[];

export const SupportedCurrencySchema = z.enum(SUPPORTED_CURRENCIES);

const GROUPING = new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 });

/** Minor-unit amounts must be safe integers (Postgres INT columns). */
export const MinorAmountSchema = z.number().int().min(0).max(2_147_483_647);

/**
 * Formats an integer minor-unit amount, e.g. `formatMinorCurrency(1500050, 'USD')`
 * → `"15,000.50 USD"`, `formatMinorCurrency(15000, 'AMD')` → `"15,000 AMD"`.
 * Uses integer (BigInt) arithmetic only.
 */
export function formatMinorCurrency(amountMinor: number, currency: SupportedCurrency): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError('amountMinor must be a safe integer');
  }
  const decimals = CURRENCY_DECIMALS[currency];
  const negative = amountMinor < 0;
  const abs = BigInt(Math.abs(amountMinor));
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const fraction = abs % divisor;
  const wholeText = GROUPING.format(whole);
  const fractionText = decimals > 0 ? `.${fraction.toString().padStart(decimals, '0')}` : '';
  return `${negative ? '-' : ''}${wholeText}${fractionText} ${currency}`;
}

/**
 * Parses a user-entered major-unit string ("15000", "12.5") into minor units
 * without floating-point math. Returns `null` for malformed input or too many
 * fraction digits for the currency.
 */
export function parseMajorToMinor(input: string, currency: SupportedCurrency): number | null {
  const decimals = CURRENCY_DECIMALS[currency];
  const trimmed = input.trim().replace(/[,\s]/g, '');
  const pattern =
    decimals > 0 ? new RegExp(`^(\\d+)(?:\\.(\\d{1,${String(decimals)}}))?$`) : /^(\d+)$/;
  const match = pattern.exec(trimmed);
  if (match === null) return null;
  const wholePart = match[1] ?? '0';
  const fractionPart = (match[2] ?? '').padEnd(decimals, '0');
  const minor =
    BigInt(wholePart) * 10n ** BigInt(decimals) + BigInt(fractionPart === '' ? '0' : fractionPart);
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(minor);
}

/** Converts minor units back to a major-unit string for form inputs ("12.50"). */
export function minorToMajorString(amountMinor: number, currency: SupportedCurrency): string {
  const decimals = CURRENCY_DECIMALS[currency];
  const abs = BigInt(Math.abs(amountMinor));
  const divisor = 10n ** BigInt(decimals);
  const whole = (abs / divisor).toString();
  if (decimals === 0) return `${amountMinor < 0 ? '-' : ''}${whole}`;
  const fraction = (abs % divisor).toString().padStart(decimals, '0');
  return `${amountMinor < 0 ? '-' : ''}${whole}.${fraction}`;
}

export function isSupportedCurrency(value: string): value is SupportedCurrency {
  return Object.hasOwn(CURRENCY_DECIMALS, value);
}
