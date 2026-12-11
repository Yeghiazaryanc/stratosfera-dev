import { describe, expect, it } from 'vitest';
import { AMD_PER_USD, calculateRoi, convertRoiCurrency } from '../roi';

const BASE = {
  monthlyInquiries: 1_000,
  afterHoursPct: 40,
  avgValue: 50,
  currency: 'USD',
  conversionPct: 25,
} as const;

describe('calculateRoi', () => {
  it('computes recovered bookings, revenue and ROI vs Pro', () => {
    const r = calculateRoi(BASE);
    expect(r.recoveredInquiries).toBe(400);
    expect(r.recoveredBookings).toBe(100);
    expect(r.revenueUsd).toBe(5_000);
    expect(r.revenueAmd).toBe(5_000 * AMD_PER_USD);
    expect(r.planPriceUsd).toBe(99);
    expect(r.roiMultiple).toBeCloseTo(50.5, 1);
  });

  it('returns zeros for 0 inquiries', () => {
    const r = calculateRoi({ ...BASE, monthlyInquiries: 0 });
    expect(r).toMatchObject({ recoveredBookings: 0, revenueUsd: 0, revenueAmd: 0, roiMultiple: 0 });
  });

  it('handles 100% after-hours', () => {
    const r = calculateRoi({ ...BASE, afterHoursPct: 100, conversionPct: 100 });
    expect(r.recoveredBookings).toBe(1_000);
    expect(r.revenueUsd).toBe(50_000);
  });

  it('converts AMD input to USD for the ROI multiple', () => {
    const r = calculateRoi({ ...BASE, currency: 'AMD', avgValue: 50 * AMD_PER_USD });
    expect(r.revenueAmd).toBe(5_000 * AMD_PER_USD);
    expect(r.revenueUsd).toBe(5_000);
    expect(r.revenue).toBe(r.revenueAmd);
    expect(r.roiMultiple).toBe(calculateRoi(BASE).roiMultiple);
  });

  it('clamps out-of-range and non-finite input', () => {
    const r = calculateRoi({
      monthlyInquiries: Number.NaN,
      afterHoursPct: 250,
      avgValue: -10,
      currency: 'USD',
      conversionPct: Number.POSITIVE_INFINITY,
    });
    expect(r).toMatchObject({ recoveredBookings: 0, revenueUsd: 0, roiMultiple: 0 });
    expect(calculateRoi({ ...BASE, afterHoursPct: 250 }).recoveredInquiries).toBe(1_000);
  });

  it('converts between currencies symmetrically', () => {
    expect(convertRoiCurrency(100, 'USD', 'AMD')).toBe(100 * AMD_PER_USD);
    expect(convertRoiCurrency(AMD_PER_USD, 'AMD', 'USD')).toBe(1);
    expect(convertRoiCurrency(42, 'USD', 'USD')).toBe(42);
  });
});
