import { describe, expect, it } from 'vitest';
import {
  type AvailabilityResource,
  type TimeInterval,
  computeHourlyAvailability,
  computeMultiDayAvailability,
  computeStay,
  isWithinBusinessHours,
  toLocalDate,
  zonedDateTimeToUtc,
} from '../availability';
import type { BusinessHours } from '../business-hours';
import { UpdateAiConfigRequestSchema } from '../ai-config';

const YEREVAN = 'Asia/Yerevan'; // UTC+04:00, no DST
const open = (o: string, c: string) => ({ enabled: true, open: o, close: c });
const closed = { enabled: false, open: '10:00', close: '20:00' };

// Mon–Sat 10:00–20:00, Sunday closed. 2026-12-14 is a Monday, 2026-12-13 a Sunday.
const SALON: BusinessHours = {
  mon: open('10:00', '20:00'),
  tue: open('10:00', '20:00'),
  wed: open('10:00', '20:00'),
  thu: open('10:00', '20:00'),
  fri: open('10:00', '20:00'),
  sat: open('10:00', '20:00'),
  sun: closed,
};

const ANI: AvailabilityResource = {
  id: 'a0000000-0000-4000-8000-000000000001',
  name: 'Ani',
  capacity: 1,
  kind: 'SPECIALIST',
};
const TATEV: AvailabilityResource = {
  id: 'a0000000-0000-4000-8000-000000000002',
  name: 'Tatev',
  capacity: 1,
  kind: 'SPECIALIST',
};

const DAY_BEFORE = new Date('2026-12-13T08:00:00Z');
const at = (iso: string) => new Date(iso);
const interval = (start: string, end: string): TimeInterval => ({ start: at(start), end: at(end) });

function hourly(overrides: Partial<Parameters<typeof computeHourlyAvailability>[0]> = {}) {
  return computeHourlyAvailability({
    date: '2026-12-14',
    timezone: YEREVAN,
    businessHours: SALON,
    durationMinutes: 60,
    bufferMinutes: 0,
    now: DAY_BEFORE,
    resources: [ANI],
    busyIntervalsByResource: new Map(),
    ...overrides,
  });
}

describe('zonedDateTimeToUtc', () => {
  it('converts Asia/Yerevan wall-clock time (UTC+4)', () => {
    expect(zonedDateTimeToUtc('2026-12-14', '10:00', YEREVAN).toISOString()).toBe(
      '2026-12-14T06:00:00.000Z',
    );
    expect(toLocalDate(at('2026-12-14T21:30:00Z'), YEREVAN)).toBe('2026-12-15');
  });

  it('handles DST in America/New_York', () => {
    expect(zonedDateTimeToUtc('2026-01-15', '12:00', 'America/New_York').toISOString()).toBe(
      '2026-01-15T17:00:00.000Z',
    );
    expect(zonedDateTimeToUtc('2026-07-15', '12:00', 'America/New_York').toISOString()).toBe(
      '2026-07-15T16:00:00.000Z',
    );
    // Spring-forward day: 12:00 is already EDT.
    expect(zonedDateTimeToUtc('2026-03-08', '12:00', 'America/New_York').toISOString()).toBe(
      '2026-03-08T16:00:00.000Z',
    );
  });
});

describe('computeHourlyAvailability (Asia/Yerevan)', () => {
  it('generates 30-minute-step slots inside opening hours', () => {
    const result = hourly();
    expect(result.closed).toBe(false);
    expect(result.slots[0]).toEqual({
      startAt: '2026-12-14T06:00:00.000Z',
      endAt: '2026-12-14T07:00:00.000Z',
      resourceIds: [ANI.id],
    });
    // Last 60-min slot starts at 19:00 local so it ends exactly at closing.
    expect(result.slots.at(-1)?.startAt).toBe('2026-12-14T15:00:00.000Z');
    expect(result.slots).toHaveLength(19);
  });

  it('returns no slots on a closed day', () => {
    const result = hourly({ date: '2026-12-13' });
    expect(result).toEqual({
      date: '2026-12-13',
      closed: true,
      closedReason: 'BUSINESS_HOURS',
      closureOverlapped: false,
      slots: [],
    });
  });

  it('excludes past slots and slots inside the minimum lead time', () => {
    // 11:10 local → earliest start 11:40 → first slot 12:00 local.
    const result = hourly({ now: at('2026-12-14T07:10:00Z') });
    expect(result.slots[0]?.startAt).toBe('2026-12-14T08:00:00.000Z');
  });

  it('excludes a lunch block widened by the booking buffer, per resource only', () => {
    const lunch = interval('2026-12-14T09:00:00Z', '2026-12-14T10:00:00Z'); // 13:00–14:00 local
    const result = hourly({
      resources: [ANI, TATEV],
      bufferMinutes: 15,
      busyIntervalsByResource: new Map([[ANI.id, [lunch]]]),
    });
    const freeFor = (localHhmm: string) => {
      const start = zonedDateTimeToUtc('2026-12-14', localHhmm, YEREVAN).toISOString();
      return result.slots.find((s) => s.startAt === start)?.resourceIds ?? [];
    };
    expect(freeFor('11:30')).toEqual([ANI.id, TATEV.id]); // ends 12:30 < 12:45
    expect(freeFor('12:00')).toEqual([TATEV.id]); // ends 13:00, inside buffer
    expect(freeFor('13:00')).toEqual([TATEV.id]); // Ani at lunch, Tatev still bookable
    expect(freeFor('14:00')).toEqual([TATEV.id]); // 14:00 < 14:15 buffer end
    expect(freeFor('14:30')).toEqual([ANI.id, TATEV.id]);
  });

  it('TABLE mode offers only tables with capacity >= partySize, best fit first', () => {
    const tables: AvailabilityResource[] = [
      { id: 'b0000000-0000-4000-8000-000000000006', name: 'T6', capacity: 6, kind: 'TABLE' },
      { id: 'b0000000-0000-4000-8000-000000000002', name: 'T2', capacity: 2, kind: 'TABLE' },
      { id: 'b0000000-0000-4000-8000-000000000004', name: 'T4', capacity: 4, kind: 'TABLE' },
    ];
    const ids = (partySize: number) =>
      hourly({ resources: tables, partySize, durationMinutes: 120 }).slots[0]?.resourceIds ?? [];
    expect(ids(3)).toEqual([
      'b0000000-0000-4000-8000-000000000004',
      'b0000000-0000-4000-8000-000000000006',
    ]);
    expect(ids(5)).toEqual(['b0000000-0000-4000-8000-000000000006']);
    expect(hourly({ resources: tables, partySize: 7 }).slots).toEqual([]);
  });
});

describe('isWithinBusinessHours', () => {
  it('accepts a slot ending exactly at closing and rejects one running past it', () => {
    expect(
      isWithinBusinessHours(
        interval('2026-12-14T15:00:00Z', '2026-12-14T16:00:00Z'),
        YEREVAN,
        SALON,
      ),
    ).toBe(true);
    expect(
      isWithinBusinessHours(
        interval('2026-12-14T15:30:00Z', '2026-12-14T16:30:00Z'),
        YEREVAN,
        SALON,
      ),
    ).toBe(false);
    expect(
      isWithinBusinessHours(
        interval('2026-12-13T08:00:00Z', '2026-12-13T09:00:00Z'),
        YEREVAN,
        SALON,
      ),
    ).toBe(false);
  });
});

describe('24/7 mode', () => {
  it('opens a closed day and offers starts across the whole local day', () => {
    // Sunday is closed in SALON, but a 24/7 business is always open.
    const result = hourly({ date: '2026-12-13', now: at('2026-12-01T00:00:00Z'), is24x7: true });
    expect(result.closed).toBe(false);
    expect(result.slots).toHaveLength(48); // 00:00 … 23:30 local, 30-min step
    expect(result.slots[0]?.startAt).toBe(
      zonedDateTimeToUtc('2026-12-13', '00:00', YEREVAN).toISOString(),
    );
    expect(result.slots.at(-1)?.startAt).toBe(
      zonedDateTimeToUtc('2026-12-13', '23:30', YEREVAN).toISOString(),
    );
  });

  it('still respects busy blocks, the buffer and the minimum lead time', () => {
    const night = interval('2026-12-13T22:00:00Z', '2026-12-13T23:00:00Z'); // 02:00–03:00 local Mon
    const result = hourly({
      is24x7: true,
      now: at('2026-12-13T20:00:00Z'), // 00:00 local → earliest start 00:30
      bufferMinutes: 30,
      busyIntervalsByResource: new Map([[ANI.id, [night]]]),
    });
    const starts = result.slots.map((s) => s.startAt);
    expect(starts[0]).toBe(zonedDateTimeToUtc('2026-12-14', '00:30', YEREVAN).toISOString());
    for (const blocked of ['01:00', '01:30', '02:00', '02:30', '03:00']) {
      expect(starts).not.toContain(
        zonedDateTimeToUtc('2026-12-14', blocked, YEREVAN).toISOString(),
      );
    }
    expect(starts).toContain(zonedDateTimeToUtc('2026-12-14', '00:30', YEREVAN).toISOString());
    expect(starts).toContain(zonedDateTimeToUtc('2026-12-14', '03:30', YEREVAN).toISOString());
  });

  it('yields only the hours that exist on a DST day (America/New_York, 23h)', () => {
    const result = hourly({
      date: '2026-03-08',
      timezone: 'America/New_York',
      now: at('2026-03-01T00:00:00Z'),
      is24x7: true,
    });
    expect(result.slots).toHaveLength(46);
  });

  it('isWithinBusinessHours accepts any non-empty interval', () => {
    const sundayNight = interval('2026-12-12T22:00:00Z', '2026-12-12T23:00:00Z');
    expect(isWithinBusinessHours(sundayNight, YEREVAN, SALON)).toBe(false);
    expect(isWithinBusinessHours(sundayNight, YEREVAN, SALON, { is24x7: true })).toBe(true);
  });
});

describe('computeMultiDayAvailability (hotel)', () => {
  const DOUBLE: AvailabilityResource = {
    id: 'c0000000-0000-4000-8000-000000000002',
    name: 'Double',
    capacity: 2,
    kind: 'ROOM',
  };
  const FAMILY: AvailabilityResource = {
    id: 'c0000000-0000-4000-8000-000000000004',
    name: 'Family',
    capacity: 4,
    kind: 'ROOM',
  };
  const SPA: AvailabilityResource = {
    id: 'c0000000-0000-4000-8000-000000000009',
    name: 'Spa',
    capacity: 8,
    kind: 'SPECIALIST',
  };

  const stay = (
    checkInDate: string,
    checkOutDate: string,
    overrides: Partial<Parameters<typeof computeMultiDayAvailability>[0]> = {},
  ) =>
    computeMultiDayAvailability({
      checkInDate,
      checkOutDate,
      checkInTime: '14:00',
      checkOutTime: '12:00',
      timezone: YEREVAN,
      now: DAY_BEFORE,
      resources: [DOUBLE, FAMILY, SPA],
      busyIntervalsByResource: new Map(),
      adultsCount: 2,
      unitPriceMinor: 50_000,
      ...overrides,
    });

  it('computes [check-in 14:00, check-out 12:00) and nights × price', () => {
    expect(stay('2026-12-20', '2026-12-23')).toEqual({
      ok: true,
      startAt: '2026-12-20T10:00:00.000Z',
      endAt: '2026-12-23T08:00:00.000Z',
      nightsCount: 3,
      totalPriceMinor: 150_000,
      totalGuests: 2,
      resourceIds: [DOUBLE.id, FAMILY.id],
      closureOverlapped: false,
    });
  });

  it('allows same-day turnover but blocks overlapping dates', () => {
    const previousGuest = interval('2026-12-18T10:00:00Z', '2026-12-20T08:00:00Z'); // out 12:00 on the 20th
    const turnover = stay('2026-12-20', '2026-12-22', {
      busyIntervalsByResource: new Map([[DOUBLE.id, [previousGuest]]]),
    });
    expect(turnover.ok && turnover.resourceIds).toEqual([DOUBLE.id, FAMILY.id]);

    const overlapping = interval('2026-12-21T10:00:00Z', '2026-12-22T08:00:00Z');
    const blocked = stay('2026-12-20', '2026-12-22', {
      busyIntervalsByResource: new Map([[DOUBLE.id, [overlapping]]]),
    });
    expect(blocked.ok && blocked.resourceIds).toEqual([FAMILY.id]);
  });

  it('filters ROOM resources by total guests (adults + children)', () => {
    const result = stay('2026-12-20', '2026-12-21', { adultsCount: 3, childrenCount: 1 });
    expect(result.ok && result.resourceIds).toEqual([FAMILY.id]);
    const none = stay('2026-12-20', '2026-12-21', { adultsCount: 4, childrenCount: 1 });
    expect(none.ok && none.resourceIds).toEqual([]);
  });

  it('rejects invalid ranges, over-long stays and past check-in', () => {
    expect(stay('2026-12-20', '2026-12-20')).toEqual({
      ok: false,
      reason: 'CHECKOUT_NOT_AFTER_CHECKIN',
    });
    expect(stay('2026-12-20', '2026-12-19')).toEqual({
      ok: false,
      reason: 'CHECKOUT_NOT_AFTER_CHECKIN',
    });
    expect(stay('2026-12-20', '2027-03-01')).toEqual({ ok: false, reason: 'STAY_TOO_LONG' });
    expect(stay('2026-12-10', '2026-12-12')).toEqual({ ok: false, reason: 'CHECKIN_IN_PAST' });
    expect(computeStay('2026-02-30', '2026-03-02')).toEqual({ ok: false, reason: 'INVALID_DATES' });
    expect(computeStay('2026-12-01', '2027-01-30')).toEqual({ ok: true, nightsCount: 60 });
  });
});

describe('UpdateAiConfigRequestSchema.googleMapsUrl', () => {
  it('accepts http(s) and rejects javascript:/data: URLs', () => {
    expect(
      UpdateAiConfigRequestSchema.safeParse({ googleMapsUrl: 'https://maps.app.goo.gl/abc' })
        .success,
    ).toBe(true);
    expect(
      UpdateAiConfigRequestSchema.safeParse({ googleMapsUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
    expect(
      UpdateAiConfigRequestSchema.safeParse({ googleMapsUrl: 'data:text/html,<b>x</b>' }).success,
    ).toBe(false);
    expect(UpdateAiConfigRequestSchema.safeParse({ bookingBufferMinutes: 121 }).success).toBe(
      false,
    );
  });
});
