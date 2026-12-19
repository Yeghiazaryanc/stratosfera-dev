import { zonedDateTimeToUtc } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { MAX_SUGGESTED_SLOTS, suggestSlots } from '../modules/bookings/slot-suggestions';

const TZ = 'Asia/Yerevan';
const DATE = '2027-03-10';
const slot = (time: string) => ({ startAt: zonedDateTimeToUtc(DATE, time, TZ).toISOString() });
const local = (s: { startAt: string }) =>
  new Date(s.startAt).toLocaleTimeString('en-GB', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
  });

/** 09:00 … 17:00 every 30 min (17 slots). */
const DAY = Array.from({ length: 17 }, (_, i) => {
  const minutes = 9 * 60 + i * 30;
  return slot(
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
  );
});

const times = (r: { suggested: { startAt: string }[] }) => r.suggested.map(local);

describe('suggestSlots', () => {
  it('never returns more than 2 slots', () => {
    for (let n = 0; n <= DAY.length; n += 1) {
      const r = suggestSlots(DAY.slice(0, n), {}, TZ);
      expect(r.suggested.length).toBeLessThanOrEqual(MAX_SUGGESTED_SLOTS);
      expect(r.matchingCount).toBe(n);
    }
  });

  it('without a preference: first slot + a well-spaced one near the middle', () => {
    expect(times(suggestSlots(DAY, {}, TZ))).toEqual(['09:00', '13:00']);
  });

  it('returns both slots when only 2 match, even if adjacent', () => {
    expect(times(suggestSlots([slot('18:00'), slot('18:30')], {}, TZ))).toEqual([
      '18:00',
      '18:30',
    ]);
  });

  it('never picks the adjacent slot when 3+ match', () => {
    const r = suggestSlots([slot('18:00'), slot('18:30'), slot('19:00')], {}, TZ);
    expect(times(r)).toEqual(['18:00', '19:00']);
  });

  it('handles empty and single-slot days', () => {
    expect(suggestSlots([], {}, TZ)).toEqual({ suggested: [], matchingCount: 0 });
    expect(times(suggestSlots([slot('10:00')], {}, TZ))).toEqual(['10:00']);
  });

  it('preferredTime: the 2 closest slots, chronological', () => {
    expect(times(suggestSlots(DAY, { preferredTime: '14:10' }, TZ))).toEqual(['14:00', '14:30']);
    expect(times(suggestSlots(DAY, { preferredTime: '07:00' }, TZ))).toEqual(['09:00', '09:30']);
    expect(times(suggestSlots(DAY, { preferredTime: '23:00' }, TZ))).toEqual(['16:30', '17:00']);
  });

  it('preferredTime: an exact free slot is always included', () => {
    expect(times(suggestSlots(DAY, { preferredTime: '12:30' }, TZ))).toContain('12:30');
  });

  it('preferredTime: equal distance ties go to the earlier slot (deterministic)', () => {
    // 10:15 is 15 min from both 10:00 and 10:30; then 9:30/11:00 tie at 45 min.
    const slots = [slot('09:30'), slot('10:00'), slot('10:30'), slot('11:00')];
    expect(times(suggestSlots(slots, { preferredTime: '10:15' }, TZ))).toEqual(['10:00', '10:30']);
    const sparse = [slot('09:30'), slot('11:00')];
    expect(times(suggestSlots(sparse, { preferredTime: '10:15' }, TZ))).toEqual([
      '09:30',
      '11:00',
    ]);
    const three = [slot('09:00'), slot('10:00'), slot('11:00')];
    // 09:00 and 11:00 tie at 60 min from 10:00 → the earlier (09:00) wins.
    expect(times(suggestSlots(three, { preferredTime: '10:00' }, TZ))).toEqual(['09:00', '10:00']);
  });

  it('afterTime / beforeTime are inclusive', () => {
    const r = suggestSlots(DAY, { afterTime: '16:00' }, TZ);
    expect(r.matchingCount).toBe(3);
    expect(times(r)).toEqual(['16:00', '17:00']);
    const b = suggestSlots(DAY, { beforeTime: '09:30' }, TZ);
    expect(times(b)).toEqual(['09:00', '09:30']);
    const exact = suggestSlots(DAY, { afterTime: '12:00', beforeTime: '12:00' }, TZ);
    expect(times(exact)).toEqual(['12:00']);
  });

  it('an inverted window (afterTime > beforeTime) matches nothing', () => {
    expect(suggestSlots(DAY, { afterTime: '15:00', beforeTime: '10:00' }, TZ)).toEqual({
      suggested: [],
      matchingCount: 0,
    });
  });

  it('combines a window with preferredTime', () => {
    expect(
      times(suggestSlots(DAY, { afterTime: '13:00', preferredTime: '10:00' }, TZ)),
    ).toEqual(['13:00', '13:30']);
  });

  it('filters by tenant-local time, not UTC (slots near local midnight)', () => {
    // 23:30 and 00:30 Yerevan fall on different UTC hours than local ones.
    const late = [
      { startAt: zonedDateTimeToUtc(DATE, '22:30', TZ).toISOString() },
      { startAt: zonedDateTimeToUtc(DATE, '23:30', TZ).toISOString() },
    ];
    expect(times(suggestSlots(late, { afterTime: '23:00' }, TZ))).toEqual(['23:30']);
    expect(times(suggestSlots(late, { beforeTime: '20:00' }, TZ))).toEqual([]);
  });
});
