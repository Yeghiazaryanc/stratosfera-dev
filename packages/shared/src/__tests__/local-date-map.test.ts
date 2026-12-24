import { describe, expect, it } from 'vitest';
import { buildLocalDateMap } from '../availability';

const TZ = 'Asia/Yerevan';

describe('buildLocalDateMap', () => {
  it('returns 7 labelled local dates with weekdays', () => {
    const map = buildLocalDateMap(new Date('2026-12-19T21:00:00Z'), TZ); // 01:00 on Sunday the 20th in Yerevan
    expect(map).toHaveLength(7);
    expect(map[0]).toEqual({ label: 'Today', weekday: 'Sunday', date: '2026-12-20' });
    expect(map[1]).toEqual({ label: 'Tomorrow', weekday: 'Monday', date: '2026-12-21' });
    expect(map[2]?.label).toBe('In 2 days');
  });

  it('resolves "tomorrow" in tenant time, not UTC (staging: Mon 17:05 Yerevan)', () => {
    const map = buildLocalDateMap(new Date('2026-12-21T13:05:00Z'), TZ);
    expect(map[0]).toEqual({ label: 'Today', weekday: 'Monday', date: '2026-12-21' });
    expect(map[1]).toEqual({ label: 'Tomorrow', weekday: 'Tuesday', date: '2026-12-22' });
  });

  it('uses the tenant date when UTC is still on the previous day', () => {
    // 23:30Z on the 31st is already 03:30 on Jan 1 in Yerevan.
    const map = buildLocalDateMap(new Date('2026-12-31T23:30:00Z'), TZ);
    expect(map[0]).toEqual({ label: 'Today', weekday: 'Friday', date: '2027-01-01' });
    expect(map[1]?.date).toBe('2027-01-02');
  });

  it('rolls over the year', () => {
    const map = buildLocalDateMap(new Date('2026-12-30T12:00:00Z'), TZ);
    expect(map.map((e) => e.date).slice(0, 3)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
    expect(map[2]?.weekday).toBe('Friday');
  });

  it('keeps calendar days across a DST change', () => {
    const map = buildLocalDateMap(new Date('2026-03-07T15:00:00Z'), 'America/New_York');
    expect(map.map((e) => e.date)).toEqual([
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
      '2026-03-11',
      '2026-03-12',
      '2026-03-13',
    ]);
    expect(map[1]?.weekday).toBe('Sunday');
  });
});
