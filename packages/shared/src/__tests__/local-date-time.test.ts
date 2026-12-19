import { describe, expect, it } from 'vitest';
import { resolveLocalDateTime, toLocalDate, toLocalTime } from '../availability';

const iso = (date: string, time: string, tz: string): string => {
  const r = resolveLocalDateTime(date, time, tz);
  if (!r.ok) throw new Error(`expected ${date} ${time} ${tz} to resolve, got ${r.reason}`);
  return r.instant.toISOString();
};

describe('resolveLocalDateTime', () => {
  it('Asia/Yerevan (UTC+4, no DST): 10:00 → 06:00Z (the staging bug stored 07:00Z)', () => {
    expect(iso('2026-12-21', '10:00', 'Asia/Yerevan')).toBe('2026-12-21T06:00:00.000Z');
    expect(iso('2027-07-01', '23:30', 'Asia/Yerevan')).toBe('2027-07-01T19:30:00.000Z');
    expect(iso('2027-07-01', '00:15', 'Asia/Yerevan')).toBe('2027-06-30T20:15:00.000Z');
  });

  it('Europe/Paris uses +2 in summer and +1 in winter', () => {
    expect(iso('2027-07-01', '10:00', 'Europe/Paris')).toBe('2027-07-01T08:00:00.000Z');
    expect(iso('2027-01-15', '10:00', 'Europe/Paris')).toBe('2027-01-15T09:00:00.000Z');
  });

  it('rejects a spring-forward gap time (Paris 2027-03-28 02:30, New York 2027-03-14 02:30)', () => {
    expect(resolveLocalDateTime('2027-03-28', '02:30', 'Europe/Paris')).toEqual({
      ok: false,
      reason: 'NONEXISTENT_LOCAL_TIME',
    });
    expect(resolveLocalDateTime('2027-03-14', '02:30', 'America/New_York')).toEqual({
      ok: false,
      reason: 'NONEXISTENT_LOCAL_TIME',
    });
    // Just outside the gap resolves normally.
    expect(iso('2027-03-28', '03:00', 'Europe/Paris')).toBe('2027-03-28T01:00:00.000Z');
    expect(iso('2027-03-28', '01:59', 'Europe/Paris')).toBe('2027-03-28T00:59:00.000Z');
  });

  it('resolves an ambiguous fall-back time to its first occurrence', () => {
    // Paris 2027-10-31 02:30 happens at 00:30Z (CEST) and again at 01:30Z (CET).
    expect(iso('2027-10-31', '02:30', 'Europe/Paris')).toBe('2027-10-31T00:30:00.000Z');
    // New York 2027-11-07 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
    expect(iso('2027-11-07', '01:30', 'America/New_York')).toBe('2027-11-07T05:30:00.000Z');
  });

  it('always round-trips to the requested wall clock', () => {
    for (const tz of ['Asia/Yerevan', 'Europe/Paris', 'America/New_York', 'Asia/Kolkata']) {
      for (const [date, time] of [
        ['2027-03-28', '03:30'],
        ['2027-10-31', '02:30'],
        ['2027-11-07', '01:30'],
        ['2027-12-31', '23:59'],
      ] as const) {
        const r = resolveLocalDateTime(date, time, tz);
        if (!r.ok) continue;
        expect(toLocalDate(r.instant, tz)).toBe(date);
        expect(toLocalTime(r.instant, tz)).toBe(time);
      }
    }
  });

  it('rejects malformed dates and times', () => {
    for (const [date, time] of [
      ['2027-02-30', '10:00'],
      ['2027-13-01', '10:00'],
      ['21.12.2026', '10:00'],
      ['2027-01-01', '24:00'],
      ['2027-01-01', '9:00'],
      ['2027-01-01', '10:60'],
    ] as const) {
      expect(resolveLocalDateTime(date, time, 'Europe/Paris')).toEqual({
        ok: false,
        reason: 'INVALID_LOCAL_DATE_TIME',
      });
    }
  });
});
