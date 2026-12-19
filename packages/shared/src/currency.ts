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

/**
 * Fixed reference rates (AMD per 1 major unit) for scaling AMD-authored
 * template starter prices. Stored as integer ratios so all math is exact.
 * Starter prices are placeholders that owners edit, not live FX quotes.
 */
const STARTER_AMD_PER_MAJOR: Readonly<
  Record<SupportedCurrency, { num: number; den: number }>
> = {
  AMD: { num: 1, den: 1 },
  USD: { num: 390, den: 1 },
  EUR: { num: 420, den: 1 },
  RUB: { num: 9, den: 2 },
};

/** "Nice" rounding step (major units) for a converted starter price. */
function starterRoundingStep(currency: SupportedCurrency, approxMajor: number): number {
  if (currency === 'RUB') return approxMajor < 1_000 ? 50 : 100;
  if (approxMajor < 20) return 1;
  if (approxMajor < 200) return 5;
  return 10;
}

/**
 * Scales an AMD-authored template starter price into `currency` minor units,
 * rounded to a realistic "nice" amount (e.g. 12,000 AMD → 3000 USD minor = $30,
 * → 270000 RUB minor = ₽2,700). Pure and deterministic; a positive price
 * never rounds to zero. AMD amounts are returned unchanged.
 */
export function starterPriceMinor(priceAmd: number, currency: SupportedCurrency): number {
  if (!Number.isSafeInteger(priceAmd) || priceAmd < 0) {
    throw new RangeError('priceAmd must be a non-negative safe integer');
  }
  if (currency === 'AMD' || priceAmd === 0) return priceAmd;
  const { num, den } = STARTER_AMD_PER_MAJOR[currency];
  const scaled = priceAmd * den;
  const step = starterRoundingStep(currency, Math.floor(scaled / num));
  const unit = num * step;
  // Integer half-up rounding of scaled / unit.
  const steps = Math.max(1, Math.floor((2 * scaled + unit) / (2 * unit)));
  return steps * step * 10 ** CURRENCY_DECIMALS[currency];
}
