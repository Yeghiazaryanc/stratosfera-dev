import { describe, expect, it } from 'vitest';
import {
  type BusinessHours,
  BusinessHoursSchema,
  DEFAULT_BUSINESS_HOURS,
  TimezoneSchema,
  isAfterHours,
  parseBusinessHours,
  toZonedWeekTime,
} from '../business-hours';

const YEREVAN = 'Asia/Yerevan'; // UTC+04:00, no DST

const open = (o: string, c: string) => ({ enabled: true, open: o, close: c });
const closed = { enabled: false, open: '10:00', close: '20:00' };

// Aura Beauty demo schedule: Mon–Sat 10:00–20:00, Sunday closed.
const SALON: BusinessHours = {
  mon: open('10:00', '20:00'),
  tue: open('10:00', '20:00'),
  wed: open('10:00', '20:00'),
  thu: open('10:00', '20:00'),
  fri: open('10:00', '20:00'),
  sat: open('10:00', '20:00'),
  sun: closed,
};

describe('isAfterHours (Asia/Yerevan)', () => {
  // 2026-12-14 is a Monday.
  it('treats opening time as inclusive', () => {
    expect(isAfterHours(new Date('2026-12-14T06:00:00Z'), YEREVAN, SALON)).toBe(false); // 10:00
    expect(isAfterHours(new Date('2026-12-14T05:59:00Z'), YEREVAN, SALON)).toBe(true); // 09:59
  });

  it('treats closing time as exclusive', () => {
    expect(isAfterHours(new Date('2026-12-14T15:59:00Z'), YEREVAN, SALON)).toBe(false); // 19:59
    expect(isAfterHours(new Date('2026-12-14T16:00:00Z'), YEREVAN, SALON)).toBe(true); // 20:00
  });

  it('reports a closed day (Sunday) as after-hours all day', () => {
    expect(isAfterHours(new Date('2026-12-13T08:00:00Z'), YEREVAN, SALON)).toBe(true); // Sun 12:00
  });

  it('uses the tenant timezone, not UTC, to resolve the weekday', () => {
    // Saturday 21:30 UTC is already Sunday 01:30 in Yerevan.
    const satNightUtc = new Date('2026-12-12T21:30:00Z');
    expect(toZonedWeekTime(satNightUtc, YEREVAN)).toEqual({ weekday: 'sun', minutes: 90 });
    expect(toZonedWeekTime(satNightUtc, 'UTC')).toEqual({ weekday: 'sat', minutes: 21 * 60 + 30 });
  });

  it('handles midnight boundaries across the day change', () => {
    const lateNight: BusinessHours = {
      ...SALON,
      mon: open('18:00', '23:59'),
      tue: open('00:00', '02:00'),
    };
    // Mon 23:58 Yerevan → open; Mon 23:59 → closed (exclusive close).
    expect(isAfterHours(new Date('2026-12-14T19:58:00Z'), YEREVAN, lateNight)).toBe(false);
    expect(isAfterHours(new Date('2026-12-14T19:59:00Z'), YEREVAN, lateNight)).toBe(true);
    // Mon 20:00 UTC = Tue 00:00 Yerevan → open per Tuesday's schedule.
    expect(isAfterHours(new Date('2026-12-14T20:00:00Z'), YEREVAN, lateNight)).toBe(false);
    // Same instant evaluated in UTC is Monday 20:00 → still inside Mon 18:00–23:59.
    expect(isAfterHours(new Date('2026-12-14T20:00:00Z'), 'UTC', lateNight)).toBe(false);
    // Tue 02:00 Yerevan → closed.
    expect(isAfterHours(new Date('2026-12-14T22:00:00Z'), YEREVAN, lateNight)).toBe(true);
  });
});

describe('isAfterHours in 24/7 mode', () => {
  it('is never after hours, even on a closed day at night', () => {
    const sundayNight = new Date('2026-12-12T23:30:00Z'); // Sun 03:30 local
    expect(isAfterHours(sundayNight, YEREVAN, SALON)).toBe(true);
    expect(isAfterHours(sundayNight, YEREVAN, SALON, { is24x7: true })).toBe(false);
  });
});

describe('BusinessHoursSchema', () => {
  it('treats missing days in stored JSON ({} default) as closed', () => {
    const parsed = parseBusinessHours({});
    expect(Object.values(parsed).every((d) => !d.enabled)).toBe(true);
    expect(isAfterHours(new Date('2026-12-14T08:00:00Z'), YEREVAN, parsed)).toBe(true);
  });

  it('rejects close <= open on enabled days and malformed times', () => {
    expect(BusinessHoursSchema.safeParse({ mon: open('20:00', '10:00') }).success).toBe(false);
    expect(BusinessHoursSchema.safeParse({ mon: open('9:00', '18:00') }).success).toBe(false);
    expect(BusinessHoursSchema.safeParse({ mon: open('24:00', '25:00') }).success).toBe(false);
  });

  it('ships a valid default schedule', () => {
    expect(BusinessHoursSchema.parse(DEFAULT_BUSINESS_HOURS)).toEqual(DEFAULT_BUSINESS_HOURS);
  });
});

describe('TimezoneSchema', () => {
  it('accepts IANA zones and rejects unknown ones', () => {
    expect(TimezoneSchema.safeParse('Asia/Yerevan').success).toBe(true);
    expect(TimezoneSchema.safeParse('Mars/Olympus').success).toBe(false);
  });
});
