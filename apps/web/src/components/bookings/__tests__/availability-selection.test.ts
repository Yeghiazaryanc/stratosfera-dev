import type { AvailabilityQuery, AvailabilityResponse } from '@stratosfera/shared';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { availabilityQueryOptions } from '@/hooks/use-bookings';
import { type TimeSelection, isSelectionBookable } from '../time-picker';

const SERVICE_ID = '3f0c6a52-6d0e-4c55-9a53-0f6f7f1f2a10';
const DAY_1 = '2027-01-11';
const DAY_2 = '2027-01-12';

const slotAt = (date: string) => `${date}T09:00:00.000Z`;

function hourly(date: string): AvailabilityResponse {
  return {
    mode: 'HOURLY',
    date,
    timezone: 'Asia/Yerevan',
    closed: false,
    closedReason: null,
    closureOverlapped: false,
    durationMinutes: 60,
    slots: [{ startAt: slotAt(date), endAt: `${date}T10:00:00.000Z`, resourceIds: [] }],
    resources: [],
  };
}

function stay(checkInDate: string, checkOutDate: string, available = true): AvailabilityResponse {
  return {
    mode: 'MULTI_DAY',
    checkInDate,
    checkOutDate,
    timezone: 'Asia/Yerevan',
    startAt: slotAt(checkInDate),
    endAt: slotAt(checkOutDate),
    nightsCount: 1,
    totalPriceMinor: null,
    priceStatus: 'UNSET',
    currency: 'AMD',
    available,
    closureOverlapped: false,
    resourceIds: [],
    resources: [],
  };
}

const selection = (overrides: Partial<TimeSelection> = {}): TimeSelection => ({
  date: DAY_1,
  startAt: null,
  checkIn: DAY_1,
  checkOut: DAY_2,
  ...overrides,
});

const query = (date: string, extra: Partial<AvailabilityQuery> = {}): AvailabilityQuery => ({
  serviceId: SERVICE_ID,
  date,
  ...extra,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('availabilityQueryOptions', () => {
  it('exposes no slots of the previous date while the new date loads', async () => {
    const pending: (() => void)[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      const date = new URL(input, 'http://localhost').searchParams.get('date') ?? '';
      return new Promise<Response>((resolve) => {
        pending.push(() => {
          resolve(Response.json(hourly(date)));
        });
      });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, availabilityQueryOptions(query(DAY_1)));
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() => {
        expect(pending).toHaveLength(1);
      });
      pending[0]?.();
      await vi.waitFor(() => {
        expect(observer.getCurrentResult().data).toEqual(hourly(DAY_1));
      });

      observer.setOptions(availabilityQueryOptions(query(DAY_2)));
      const loading = observer.getCurrentResult();
      expect(loading).toMatchObject({ isPending: true, isPlaceholderData: false });
      expect(loading.data).toBeUndefined();
      const picked = selection({ date: DAY_2, startAt: slotAt(DAY_1) });
      expect(isSelectionBookable('HOURLY', picked, loading.data)).toBe(false);

      await vi.waitFor(() => {
        expect(pending).toHaveLength(2);
      });
      pending[1]?.();
      await vi.waitFor(() => {
        expect(observer.getCurrentResult().data).toEqual(hourly(DAY_2));
      });
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('sends quantity and keys the cache by it', () => {
    const one = availabilityQueryOptions(query(DAY_1));
    const two = availabilityQueryOptions(query(DAY_1, { quantity: 2 }));
    expect(two.queryKey.at(-1)).toContain('quantity=2');
    expect(two.queryKey).not.toEqual(one.queryKey);
  });

  it('is disabled without a complete query', () => {
    expect(availabilityQueryOptions(null).enabled).toBe(false);
  });
});

describe('isSelectionBookable', () => {
  it('requires the slot to be in the availability of the selected date', () => {
    const picked = selection({ startAt: slotAt(DAY_1) });
    expect(isSelectionBookable('HOURLY', picked, hourly(DAY_1))).toBe(true);
    expect(isSelectionBookable('HOURLY', picked, undefined)).toBe(false);
    expect(isSelectionBookable('HOURLY', selection(), hourly(DAY_1))).toBe(false);
    // Date already changed, response still for the old date.
    expect(isSelectionBookable('HOURLY', { ...picked, date: DAY_2 }, hourly(DAY_1))).toBe(false);
    // Old slot kept, response already for the new date.
    expect(isSelectionBookable('HOURLY', { ...picked, date: DAY_2 }, hourly(DAY_2))).toBe(false);
  });

  it('requires a stay quote for exactly the selected dates', () => {
    expect(isSelectionBookable('MULTI_DAY', selection(), stay(DAY_1, DAY_2))).toBe(true);
    expect(isSelectionBookable('MULTI_DAY', selection(), stay(DAY_1, DAY_2, false))).toBe(false);
    expect(isSelectionBookable('MULTI_DAY', selection(), stay(DAY_1, '2027-01-13'))).toBe(false);
    expect(isSelectionBookable('MULTI_DAY', selection(), undefined)).toBe(false);
  });
});
