import { describe, expect, it } from 'vitest';
import {
  WeeklyWinSendPayloadSchema,
  isoWeekOf,
  mondayOf,
  weeklyWinRanges,
  weeklyWinWindow,
} from '../weekly-win';

describe('isoWeekOf', () => {
  it.each([
    ['2026-01-01', '2026-W01'], // Thursday → week 1 of 2026
    ['2026-12-18', '2026-W51'],
    ['2026-12-31', '2026-W53'], // 2026 starts on a Thursday → 53 ISO weeks
    ['2027-01-01', '2026-W53'], // Friday belongs to the previous ISO year
    ['2027-01-03', '2026-W53'],
    ['2027-01-04', '2027-W01'],
    ['2021-01-03', '2020-W53'],
    ['2024-12-30', '2025-W01'], // Monday counted in the next ISO year
  ])('%s → %s', (date, week) => {
    expect(isoWeekOf(date)).toBe(week);
  });

  it('rejects malformed dates', () => {
    expect(() => isoWeekOf('2026-13-01')).toThrow(RangeError);
  });
});

describe('mondayOf', () => {
  it.each([
    ['2026-12-14', '2026-12-14'],
    ['2026-12-18', '2026-12-14'],
    ['2026-12-20', '2026-12-14'], // Sunday closes the ISO week
    ['2027-01-01', '2026-12-28'],
  ])('%s → %s', (date, monday) => {
    expect(mondayOf(date)).toBe(monday);
  });
});

describe('weeklyWinWindow', () => {
  it('is due only during local Friday 20:00–20:59 (Asia/Yerevan, UTC+4)', () => {
    const tz = 'Asia/Yerevan';
    expect(weeklyWinWindow(new Date('2026-12-18T16:00:00Z'), tz)).toEqual({
      due: true,
      localDate: '2026-12-18',
      isoWeek: '2026-W51',
    });
    expect(weeklyWinWindow(new Date('2026-12-18T16:59:00Z'), tz).due).toBe(true);
    expect(weeklyWinWindow(new Date('2026-12-18T15:59:00Z'), tz).due).toBe(false);
    expect(weeklyWinWindow(new Date('2026-12-18T17:00:00Z'), tz).due).toBe(false);
    expect(weeklyWinWindow(new Date('2026-12-17T16:30:00Z'), tz).due).toBe(false);
  });

  it('uses the local (not UTC) Friday in America/New_York across DST', () => {
    // 20:00 EST = 01:00Z next day (before the 2026-03-08 switch) …
    expect(weeklyWinWindow(new Date('2026-03-07T01:00:00Z'), 'America/New_York').due).toBe(true);
    // … and 20:00 EDT = 00:00Z next day after it.
    expect(weeklyWinWindow(new Date('2026-03-14T00:00:00Z'), 'America/New_York').due).toBe(true);
    expect(weeklyWinWindow(new Date('2026-03-14T01:00:00Z'), 'America/New_York').due).toBe(false);
  });

  it('handles :45 offsets (Asia/Kathmandu, UTC+5:45)', () => {
    // 15:00Z = 20:45 local → due; 14:00Z = 19:45 local → not yet.
    expect(weeklyWinWindow(new Date('2026-12-18T15:00:00Z'), 'Asia/Kathmandu').due).toBe(true);
    expect(weeklyWinWindow(new Date('2026-12-18T14:00:00Z'), 'Asia/Kathmandu').due).toBe(false);
  });

  it('labels the year-end Friday with ISO week 53', () => {
    const w = weeklyWinWindow(new Date('2027-01-01T16:30:00Z'), 'Asia/Yerevan');
    expect(w).toMatchObject({ due: true, localDate: '2027-01-01', isoWeek: '2026-W53' });
  });

  it.each([
    'Asia/Yerevan',
    'America/New_York',
    'Asia/Kathmandu',
    'Asia/Kolkata',
    'America/St_Johns',
    'Pacific/Chatham',
    'Pacific/Kiritimati',
    'Pacific/Pago_Pago',
  ])('hourly UTC ticks hit the window exactly once per week in %s', (tz) => {
    for (const weekStart of [
      '2026-03-02T00:00:00Z',
      '2026-10-26T00:00:00Z',
      '2026-12-14T00:00:00Z',
    ]) {
      let due = 0;
      const start = Date.parse(weekStart);
      for (let h = 0; h < 7 * 24; h += 1) {
        if (weeklyWinWindow(new Date(start + h * 3_600_000), tz).due) due += 1;
      }
      expect(due, `${tz} week of ${weekStart}`).toBe(1);
    }
  });
});

describe('weeklyWinRanges', () => {
  it('computes this week (Mon 00:00 → now) and next week in Asia/Yerevan', () => {
    const now = new Date('2026-12-18T16:30:00Z');
    const r = weeklyWinRanges(now, 'Asia/Yerevan');
    expect(r.thisWeek.start.toISOString()).toBe('2026-12-13T20:00:00.000Z');
    expect(r.thisWeek.end).toEqual(now);
    expect(r.nextWeek.start.toISOString()).toBe('2026-12-20T20:00:00.000Z');
    expect(r.nextWeek.end.toISOString()).toBe('2026-12-27T20:00:00.000Z');
  });

  it('follows the DST switch inside next week (America/New_York)', () => {
    const r = weeklyWinRanges(new Date('2026-03-07T01:00:00Z'), 'America/New_York');
    expect(r.thisWeek.start.toISOString()).toBe('2026-03-02T05:00:00.000Z'); // EST
    expect(r.nextWeek.start.toISOString()).toBe('2026-03-09T04:00:00.000Z'); // EDT
    expect(r.nextWeek.end.toISOString()).toBe('2026-03-16T04:00:00.000Z');
  });
});

describe('WeeklyWinSendPayloadSchema', () => {
  it('requires a uuid tenant and a YYYY-Www week', () => {
    const tenantId = '7d0a3c4e-2b1f-4c5d-8e9f-0a1b2c3d4e5f';
    expect(
      WeeklyWinSendPayloadSchema.safeParse({ tenantId, isoWeek: '2026-W51', correlationId: 'c' })
        .success,
    ).toBe(true);
    expect(
      WeeklyWinSendPayloadSchema.safeParse({ tenantId, isoWeek: '2026-51', correlationId: 'c' })
        .success,
    ).toBe(false);
    expect(
      WeeklyWinSendPayloadSchema.safeParse({
        tenantId: 'x',
        isoWeek: '2026-W51',
        correlationId: 'c',
      }).success,
    ).toBe(false);
  });
});
