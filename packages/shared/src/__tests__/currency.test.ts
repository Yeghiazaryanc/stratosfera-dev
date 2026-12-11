import { describe, expect, it } from 'vitest';
import { formatMinorCurrency, minorToMajorString, parseMajorToMinor } from '../currency';

describe('formatMinorCurrency', () => {
  it('formats zero-decimal AMD with grouping', () => {
    expect(formatMinorCurrency(15_000, 'AMD')).toBe('15,000 AMD');
    expect(formatMinorCurrency(0, 'AMD')).toBe('0 AMD');
  });

  it('formats two-decimal currencies from minor units', () => {
    expect(formatMinorCurrency(1_250, 'USD')).toBe('12.50 USD');
    expect(formatMinorCurrency(5, 'EUR')).toBe('0.05 EUR');
    expect(formatMinorCurrency(123_456_789, 'RUB')).toBe('1,234,567.89 RUB');
  });

  it('rejects non-integer amounts', () => {
    expect(() => formatMinorCurrency(12.5, 'USD')).toThrow(RangeError);
  });
});

describe('parseMajorToMinor / minorToMajorString', () => {
  it('parses without floating-point drift', () => {
    expect(parseMajorToMinor('0.1', 'USD')).toBe(10);
    expect(parseMajorToMinor('19.99', 'USD')).toBe(1_999);
    expect(parseMajorToMinor('15,000', 'AMD')).toBe(15_000);
  });

  it('rejects too many fraction digits and garbage', () => {
    expect(parseMajorToMinor('1.234', 'USD')).toBeNull();
    expect(parseMajorToMinor('10.5', 'AMD')).toBeNull();
    expect(parseMajorToMinor('abc', 'USD')).toBeNull();
    expect(parseMajorToMinor('-5', 'USD')).toBeNull();
  });

  it('round-trips', () => {
    expect(minorToMajorString(1_999, 'USD')).toBe('19.99');
    expect(minorToMajorString(15_000, 'AMD')).toBe('15000');
  });
});
