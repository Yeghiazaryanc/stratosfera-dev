import { PLAN_TIERS } from './plans';

/** Currencies the interactive ROI estimator accepts. */
export const ROI_CURRENCIES = ['USD', 'AMD'] as const;
export type RoiCurrency = (typeof ROI_CURRENCIES)[number];

/**
 * Fixed indicative exchange rate used only by the ROI *estimate* (not billing).
 * Kept as a constant so server and client projections are identical.
 */
export const AMD_PER_USD = 390;

export const ROI_LIMITS = {
  monthlyInquiries: { min: 0, max: 20_000 },
  afterHoursPct: { min: 0, max: 100 },
  conversionPct: { min: 0, max: 100 },
  avgValue: { min: 0, max: 100_000_000 },
} as const;

export const DEFAULT_ROI_INPUT: RoiInput = {
  monthlyInquiries: 600,
  afterHoursPct: 35,
  avgValue: 25,
  currency: 'USD',
  conversionPct: 30,
};

export interface RoiInput {
  monthlyInquiries: number;
  /** Share of inquiries that arrive after hours / would be missed (0–100). */
  afterHoursPct: number;
  /** Average booking / order value in `currency` major units. */
  avgValue: number;
  currency: RoiCurrency;
  /** Share of recovered inquiries that become bookings (0–100). */
  conversionPct: number;
}

export interface RoiResult {
  recoveredInquiries: number;
  recoveredBookings: number;
  revenueUsd: number;
  revenueAmd: number;
  /** Revenue in the input currency. */
  revenue: number;
  /** Revenue ÷ Pro plan price. 0 when there is no revenue. */
  roiMultiple: number;
  planPriceUsd: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function convertRoiCurrency(amount: number, from: RoiCurrency, to: RoiCurrency): number {
  if (from === to) return amount;
  return from === 'USD' ? amount * AMD_PER_USD : amount / AMD_PER_USD;
}

/**
 * Interactive projection of monthly revenue recovered by a 24/7 AI
 * administrator. Pure and total: any (even non-finite) input yields a finite,
 * non-negative result.
 */
export function calculateRoi(input: RoiInput): RoiResult {
  const inquiries = Math.round(
    clamp(input.monthlyInquiries, ROI_LIMITS.monthlyInquiries.min, ROI_LIMITS.monthlyInquiries.max),
  );
  const afterHours = clamp(input.afterHoursPct, 0, 100) / 100;
  const conversion = clamp(input.conversionPct, 0, 100) / 100;
  const avgValue = clamp(input.avgValue, ROI_LIMITS.avgValue.min, ROI_LIMITS.avgValue.max);

  const recoveredInquiries = Math.round(inquiries * afterHours);
  const recoveredBookings = Math.round(inquiries * afterHours * conversion);
  const revenue = recoveredBookings * avgValue;
  const revenueUsd = convertRoiCurrency(revenue, input.currency, 'USD');
  const revenueAmd = convertRoiCurrency(revenue, input.currency, 'AMD');
  const planPriceUsd = PLAN_TIERS.PRO.priceUsd;
  const roiMultiple = revenueUsd > 0 ? Math.round((revenueUsd / planPriceUsd) * 10) / 10 : 0;

  return {
    recoveredInquiries,
    recoveredBookings,
    revenueUsd: Math.round(revenueUsd),
    revenueAmd: Math.round(revenueAmd),
    revenue: Math.round(revenue),
    roiMultiple,
    planPriceUsd,
  };
}
