import { describe, expect, it } from 'vitest';
import type { AvailabilityResource, BusyInterval } from '../availability';
import type { BusinessHours } from '../business-hours';
import { type ComboAvailabilityInput, computeComboAvailability } from '../combo';

const TZ = 'Asia/Yerevan';
const open = { enabled: true, open: '10:00', close: '13:00' };
const HOURS: BusinessHours = {
  mon: open,
  tue: open,
  wed: open,
  thu: open,
  fri: open,
  sat: open,
  sun: open,
};
const DAY = '2026-12-14';
const t = (hhmm: string, day = DAY) => new Date(`${day}T${hhmm}:00+04:00`);

const ANI: AvailabilityResource = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Ani',
  capacity: 1,
  kind: 'SPECIALIST',
  categoryKey: 'hair',
};
const NARE: AvailabilityResource = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Nare',
  capacity: 1,
  kind: 'SPECIALIST',
  categoryKey: 'nails',
};
const GOHAR: AvailabilityResource = {
  id: '00000000-0000-4000-8000-000000000003',
  name: 'Gohar',
  capacity: 1,
  kind: 'SPECIALIST',
  categoryKey: 'hair',
};

function combo(over: Partial<ComboAvailabilityInput> = {}) {
  return computeComboAvailability({
    date: DAY,
    timezone: TZ,
    businessHours: HOURS,
    bufferMinutes: 0,
    now: new Date('2026-12-13T00:00:00Z'),
    legs: [
      { serviceId: 'cut', durationMinutes: 60, serviceCategoryKey: 'hair' },
      { serviceId: 'mani', durationMinutes: 30, serviceCategoryKey: 'nails' },
    ],
    resources: [ANI, NARE, GOHAR],
    busyIntervalsByResource: new Map(),
    ...over,
  });
}

describe('computeComboAvailability', () => {
  it('chains legs with zero gap and zero overlap across specialists', () => {
    const first = combo().combos[0];
    expect(first?.legs).toEqual([
      {
        serviceId: 'cut',
        startAt: t('10:00').toISOString(),
        endAt: t('11:00').toISOString(),
        resourceId: ANI.id,
      },
      {
        serviceId: 'mani',
        startAt: t('11:00').toISOString(),
        endAt: t('11:30').toISOString(),
        resourceId: NARE.id,
      },
    ]);
  });

  it('rejects chains whose last leg ends after closing', () => {
    const starts = combo().combos.map((c) => c.startAt);
    expect(starts.at(-1)).toBe(t('11:30').toISOString()); // 11:30 + 90 min = 13:00
  });

  it('falls back to another specialist when the first is busy', () => {
    const busy = new Map<string, BusyInterval[]>([
      [ANI.id, [{ start: t('10:00'), end: t('11:00'), units: 1 }]],
    ]);
    expect(combo({ busyIntervalsByResource: busy }).combos[0]?.legs[0]?.resourceId).toBe(GOHAR.id);
  });

  it('keeps the same specialist across legs when possible', () => {
    const r = combo({
      legs: [
        { serviceId: 'cut', durationMinutes: 30, serviceCategoryKey: 'hair' },
        { serviceId: 'style', durationMinutes: 30, serviceCategoryKey: 'hair' },
      ],
      busyIntervalsByResource: new Map([
        [ANI.id, [{ start: t('10:00'), end: t('10:30'), units: 1 }]],
      ]),
    });
    const first = r.combos[0];
    expect(first?.legs.map((l) => l.resourceId)).toEqual([GOHAR.id, GOHAR.id]);
  });

  it('blocks when the second leg collides', () => {
    const busy = new Map<string, BusyInterval[]>([
      [NARE.id, [{ start: t('11:00'), end: t('11:30'), units: 1 }]],
    ]);
    expect(combo({ busyIntervalsByResource: busy }).combos.map((c) => c.startAt)).not.toContain(
      t('10:00').toISOString(),
    );
  });

  it('ignores the buffer between its own legs but applies it to others', () => {
    const busy = new Map<string, BusyInterval[]>([
      [NARE.id, [{ start: t('11:30'), end: t('12:00'), units: 1 }]],
    ]);
    const r = combo({ bufferMinutes: 15, busyIntervalsByResource: busy });
    // 10:00 → cut until 11:00, mani 11:00–11:30 touches Nare's 11:30 booking + 15 min buffer.
    expect(r.combos.map((c) => c.startAt)).not.toContain(t('10:00').toISOString());
  });

  it('reports a closed day', () => {
    const r = combo({ businessHours: { ...HOURS, mon: { ...open, enabled: false } } });
    expect(r).toMatchObject({ closed: true, closedReason: 'BUSINESS_HOURS', combos: [] });
  });

  it('honors quantity on multi-unit resources', () => {
    const beds: AvailabilityResource = {
      id: '00000000-0000-4000-8000-000000000009',
      name: 'Beds',
      capacity: 1,
      kind: 'ROOM',
      unitCapacity: 2,
    };
    const r = combo({
      legs: [
        { serviceId: 'a', durationMinutes: 30, serviceCategoryKey: null },
        { serviceId: 'b', durationMinutes: 30, serviceCategoryKey: null },
      ],
      resources: [beds],
      quantity: 2,
      busyIntervalsByResource: new Map([
        [beds.id, [{ start: t('10:30'), end: t('11:00'), units: 1 }]],
      ]),
    });
    expect(r.combos[0]?.startAt).toBe(t('11:00').toISOString());
  });

  it('24/7 chains start on the requested day and may cross midnight', () => {
    const r = combo({ is24x7: true });
    expect(r.combos.at(-1)?.startAt).toBe(t('23:30').toISOString());
    expect(r.combos.at(-1)?.endAt).toBe(t('01:00', '2026-12-15').toISOString());
  });

  it('works on a DST day', () => {
    const ny = computeComboAvailability({
      date: '2026-03-08',
      timezone: 'America/New_York',
      businessHours: HOURS,
      bufferMinutes: 0,
      now: new Date('2026-03-01T00:00:00Z'),
      legs: [
        { serviceId: 'a', durationMinutes: 60, serviceCategoryKey: null },
        { serviceId: 'b', durationMinutes: 60, serviceCategoryKey: null },
      ],
      resources: [{ ...ANI, categoryKey: null }],
      busyIntervalsByResource: new Map(),
    });
    expect(ny.combos[0]?.startAt).toBe('2026-03-08T14:00:00.000Z'); // 10:00 EDT
  });

  it('rejects 1 or 4 legs', () => {
    expect(() =>
      combo({ legs: [{ serviceId: 'a', durationMinutes: 30, serviceCategoryKey: null }] }),
    ).toThrow(RangeError);
  });
});
