import { type PriceStatus, type SupportedCurrency, formatMinorCurrency } from '@stratosfera/shared';

/** "$0.000450" — USD micros with enough precision for single-message costs. */
export function formatUsdMicros(micros: number): string {
  const whole = Math.trunc(micros / 1_000_000);
  const frac = String(micros % 1_000_000).padStart(6, '0');
  return `$${String(whole)}.${frac}`;
}

/**
 * Display label for a service price. An UNSET price is never rendered as
 * "0 AMD" (and a missing amount never as a number); FREE reads as free.
 */
export function servicePriceLabel(
  priceMinor: number | null,
  status: PriceStatus,
  currency: SupportedCurrency,
  labels: { free: string; unset: string },
): string {
  if (status === 'FREE') return labels.free;
  if (status === 'UNSET' || priceMinor === null) return labels.unset;
  return formatMinorCurrency(priceMinor, currency);
}

export function formatInteger(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
