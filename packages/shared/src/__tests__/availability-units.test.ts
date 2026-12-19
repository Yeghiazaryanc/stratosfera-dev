import { describe, expect, it } from 'vitest';
import {
  type AvailabilityResource,
  type BusyInterval,
  buildLocalDateMap,
  computeHourlyAvailability,
  computeMultiDayAvailability,
  eligibleByCategory,
  freeResourceIds,
  freeUnits,
} from '../availability';
import { assertIanaTimezone, isIanaTimezone, type BusinessHours } from '../business-hours';
import { categoryKey, CategoryInputSchema } from '../categories';

const TZ = 'Asia/Yerevan'; // UTC+04:00
const open = { enabled: true, open: '10:00', close: '20:00' };
const ALL_WEEK: BusinessHours = {
  mon: open,
  tue: open,
  wed: open,
  thu: open,
  fri: open,
  sat: open,
  sun: open,
};
const DAY = '2026-12-14';
const NOW = new Date('2026-12-13T08:00:00Z');
const t = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+04:00`);
const iv = (a: string, b: string) => ({ start: t(a), end: t(b) });
const booking = (a: string, b: string, units = 1): BusyInterval => ({ ...iv(a, b), units });

function res(id: string, extra: Partial<AvailabilityResource> = {}): AvailabilityResource {
  return { id, name: id, capacity: 1, kind: 'SPECIALIST', ...extra };
}

const POOL4 = res('00000000-0000-4000-8000-000000000004', { unitCapacity: 3, name: 'Beds' });

describe('freeUnits (peak concurrency)', () => {
  it('single-unit parity with isIntervalFree: any overlap → 0', () => {
    expect(freeUnits({}, iv('10:00', '11:00'), [booking('10:30', '11:30')], 0)).toBe(0);
    expect(freeUnits({}, iv('10:00', '11:00'), [booking('11:00', '12:00')], 0)).toBe(1);
  });

  it('staggered sums use the peak, not the naive overlap sum', () => {
    const busy = [booking('10:00', '11:00', 2), booking('11:00', '12:00', 2)];
    // [10:30, 11:30) overlaps both, but at most 2 units are ever used at once.
    expect(freeUnits(POOL4, iv('10:30', '11:30'), busy, 0)).toBe(1);
    expect(freeUnits(POOL4, iv('12:00', '13:00'), busy, 0)).toBe(3);
  });

  it('peak inside the window counts', () => {
    const busy = [booking('10:00', '10:30', 1), booking('10:15', '11:00', 2)];
    expect(freeUnits(POOL4, iv('10:00', '11:00'), busy, 0)).toBe(0);
  });

  it('a full (Google / closure) block takes every unit', () => {
    expect(freeUnits(POOL4, iv('10:00', '11:00'), [iv('10:45', '12:00')], 0)).toBe(0);
  });

  it('buffer widens bookings', () => {
    expect(freeUnits({}, iv('11:00', '12:00'), [booking('10:00', '10:50')], 15)).toBe(0);
    expect(freeUnits({}, iv('11:05', '12:00'), [booking('10:00', '10:50')], 15)).toBe(1);
  });
});

describe('computeHourlyAvailability with units', () => {
  const base = {
    date: DAY,
    timezone: TZ,
    businessHours: ALL_WEEK,
    durationMinutes: 60,
    bufferMinutes: 0,
    now: NOW,
  };

  it('offers a slot while quantity fits the free units', () => {
    const busy = new Map([[POOL4.id, [booking('10:00', '11:00', 2)]]]);
    const one = computeHourlyAvailability({
      ...base,
      resources: [POOL4],
      busyIntervalsByResource: busy,
    });
    expect(one.slots[0]?.startAt).toBe(t('10:00').toISOString());
    const two = computeHourlyAvailability({
      ...base,
      resources: [POOL4],
      busyIntervalsByResource: busy,
      quantity: 2,
    });
    expect(two.slots.some((s) => s.startAt === t('10:00').toISOString())).toBe(false);
    expect(two.slots.some((s) => s.startAt === t('11:00').toISOString())).toBe(true);
  });

  it('TABLE mode: unitCapacity tables × capacity seats are orthogonal', () => {
    const tables = res('00000000-0000-4000-8000-0000000000aa', {
      kind: 'TABLE',
      capacity: 4,
      unitCapacity: 10,
    });
    const busy = new Map([[tables.id, [booking('10:00', '11:00', 9)]]]);
    const r = computeHourlyAvailability({
      ...base,
      resources: [tables],
      busyIntervalsByResource: busy,
      partySize: 4,
    });
    expect(r.slots[0]?.startAt).toBe(t('10:00').toISOString());
    const tooBig = computeHourlyAvailability({
      ...base,
      resources: [tables],
      busyIntervalsByResource: busy,
      partySize: 5,
    });
    expect(tooBig.slots).toEqual([]);
  });

  it('floating [Category] blocks consume pooled units', () => {
    const anna = res('00000000-0000-4000-8000-000000000011', { categoryKey: 'massage' });
    const bob = res('00000000-0000-4000-8000-000000000012', { categoryKey: 'massage' });
    const pool = { resourceIds: [anna.id, bob.id], blocks: [iv('10:00', '11:00')] };
    const busy = new Map([[anna.id, [booking('10:00', '11:00')]]]);
    // Anna booked in Postgres, one unnamed [Massage] event → Bob is taken too.
    const r = computeHourlyAvailability({
      ...base,
      resources: [anna, bob],
      busyIntervalsByResource: busy,
      categoryPools: [pool],
      serviceCategoryKey: 'massage',
    });
    expect(r.slots.some((s) => s.startAt === t('10:00').toISOString())).toBe(false);
    // Without the DB booking, one of the two stays free.
    const r2 = computeHourlyAvailability({
      ...base,
      resources: [anna, bob],
      busyIntervalsByResource: new Map(),
      categoryPools: [pool],
      serviceCategoryKey: 'massage',
    });
    expect(r2.slots[0]?.resourceIds).toEqual([anna.id, bob.id]);
  });

  it('a closure covering the opening window closes the day with CALENDAR_CLOSURE', () => {
    const r = computeHourlyAvailability({
      ...base,
      resources: [POOL4],
      busyIntervalsByResource: new Map([[POOL4.id, [{ ...iv('00:00', '23:59'), closure: true }]]]),
    });
    expect(r).toMatchObject({ closed: true, closedReason: 'CALENDAR_CLOSURE', slots: [] });
  });

  it('a partial closure removes slots and flags closureOverlapped', () => {
    const r = computeHourlyAvailability({
      ...base,
      resources: [POOL4],
      busyIntervalsByResource: new Map([[POOL4.id, [{ ...iv('10:00', '12:00'), closure: true }]]]),
    });
    expect(r.closed).toBe(false);
    expect(r.closureOverlapped).toBe(true);
    expect(r.slots[0]?.startAt).toBe(t('12:00').toISOString());
  });

  it('never runs past closing (closing-time boundary)', () => {
    const r = computeHourlyAvailability({
      ...base,
      resources: [POOL4],
      busyIntervalsByResource: new Map(),
    });
    expect(r.slots.at(-1)?.endAt).toBe(t('20:00').toISOString());
  });
});

describe('category eligibility', () => {
  const suite = res('00000000-0000-4000-8000-000000000021', { categoryKey: 'suite', kind: 'ROOM' });
  const def = res('00000000-0000-4000-8000-000000000022', { categoryKey: null, kind: 'ROOM' });

  it('uncategorized service → every resource', () => {
    expect(eligibleByCategory([suite, def], null)).toEqual([suite, def]);
  });

  it('categorized service → only matching resources (no overflow onto Default)', () => {
    expect(eligibleByCategory([suite, def], 'suite')).toEqual([suite]);
  });

  it('falls back to uncategorized resources only when none carries the category', () => {
    expect(eligibleByCategory([suite, def], 'villa')).toEqual([def]);
  });

  it('a full Suite and a free Default never books the Suite service onto Default', () => {
    const r = computeMultiDayAvailability({
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-21',
      checkInTime: '14:00',
      checkOutTime: '12:00',
      timezone: TZ,
      now: NOW,
      resources: [suite, def],
      busyIntervalsByResource: new Map([
        [
          suite.id,
          [
            {
              start: new Date('2026-12-19T00:00:00Z'),
              end: new Date('2026-12-25T00:00:00Z'),
              units: 1,
            },
          ],
        ],
      ]),
      unitPriceMinor: 1000,
      serviceCategoryKey: 'suite',
    });
    expect(r.ok && r.resourceIds).toEqual([]);
  });

  it('MULTI_DAY honors unitCapacity, quantity and price × quantity', () => {
    const standard = res('00000000-0000-4000-8000-000000000023', {
      kind: 'ROOM',
      capacity: 2,
      unitCapacity: 4,
      categoryKey: 'standard',
    });
    const stay = (quantity: number, booked: number) =>
      computeMultiDayAvailability({
        checkInDate: '2026-12-20',
        checkOutDate: '2026-12-22',
        checkInTime: '14:00',
        checkOutTime: '12:00',
        timezone: TZ,
        now: NOW,
        resources: [standard],
        busyIntervalsByResource: new Map([
          [
            standard.id,
            [
              {
                start: new Date('2026-12-20T10:00:00Z'),
                end: new Date('2026-12-22T08:00:00Z'),
                units: booked,
              },
            ],
          ],
        ]),
        unitPriceMinor: 1000,
        quantity,
        serviceCategoryKey: 'standard',
      });
    const ok = stay(2, 2);
    expect(ok.ok && ok.resourceIds).toEqual([standard.id]);
    expect(ok.ok && ok.totalPriceMinor).toBe(4000);
    const full = stay(3, 2);
    expect(full.ok && full.resourceIds).toEqual([]);
  });
});

describe('freeResourceIds', () => {
  it('keeps candidate order and filters by quantity', () => {
    const a = res('00000000-0000-4000-8000-000000000031', { unitCapacity: 2 });
    const b = res('00000000-0000-4000-8000-000000000032', { unitCapacity: 1 });
    const ids = freeResourceIds([a, b], {
      interval: iv('10:00', '11:00'),
      busyIntervalsByResource: new Map(),
      bufferMinutes: 0,
      quantity: 2,
    });
    expect(ids).toEqual([a.id]);
  });
});

describe('categories', () => {
  it('normalizes keys', () => {
    expect(categoryKey('  Deep   MASSAGE ')).toBe('deep massage');
    expect(categoryKey('ՍԵՆՅԱԿ')).toBe(categoryKey('սենյակ'));
    expect(categoryKey('   ')).toBeNull();
  });

  it('validates input', () => {
    expect(CategoryInputSchema.parse('  Suite ')).toBe('Suite');
    expect(CategoryInputSchema.parse('')).toBeNull();
    expect(CategoryInputSchema.safeParse('[x]').success).toBe(false);
  });
});

describe('buildLocalDateMap', () => {
  it('returns 7 labelled local dates with weekdays', () => {
    const map = buildLocalDateMap(new Date('2026-12-19T21:00:00Z'), TZ); // 01:00 on Sunday the 20th in Yerevan
    expect(map).toHaveLength(7);
    expect(map[0]).toEqual({ label: 'Today', weekday: 'Sunday', date: '2026-12-20' });
    expect(map[1]).toEqual({ label: 'Tomorrow', weekday: 'Monday', date: '2026-12-21' });
    expect(map[2]?.label).toBe('In 2 days');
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

describe('IANA timezone enforcement', () => {
  it('accepts zone names and rejects offsets / unknown zones', () => {
    expect(isIanaTimezone('Asia/Yerevan')).toBe(true);
    expect(isIanaTimezone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isIanaTimezone('UTC')).toBe(true);
    expect(isIanaTimezone('Etc/GMT+4')).toBe(true);
    expect(isIanaTimezone('+04:00')).toBe(false);
    expect(isIanaTimezone('Mars/Olympus')).toBe(false);
    expect(() => {
      assertIanaTimezone('+04:00');
    }).toThrow(RangeError);
  });
});
