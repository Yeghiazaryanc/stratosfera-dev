import type { BookingDto } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { createBookingToolset } from '../modules/bookings/booking-tools';
import type {
  BookingResult,
  CreateBookingInput,
  RescheduleBookingInput,
} from '../modules/bookings/booking.service';

const SERVICE_ID = '00000000-0000-4000-8000-0000000000e1';
const BOOKING_ID = '00000000-0000-4000-8000-0000000000e2';

function dto(startAt: Date, endAt: Date): BookingDto {
  return {
    id: BOOKING_ID,
    status: 'CONFIRMED',
    bookingMode: 'HOURLY',
    serviceId: SERVICE_ID,
    serviceName: 'Haircut',
    resourceId: '00000000-0000-4000-8000-0000000000e3',
    resourceName: 'Chair 1',
    resourceKind: 'SPECIALIST',
    contactId: '00000000-0000-4000-8000-0000000000e4',
    customerName: 'Anna',
    customerPhone: null,
    customerEmail: null,
    conversationId: null,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    partySize: null,
    adultsCount: null,
    childrenCount: null,
    quantity: 1,
    comboGroupId: null,
    comboPosition: null,
    estimatedValueMinor: 500_000,
    currency: 'AMD',
    isAfterHoursBooking: false,
    bookedBy: 'AI',
    calendarSyncStatus: 'NOT_CONNECTED',
    notes: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function result(startAt: Date): BookingResult {
  return {
    booking: dto(startAt, new Date(startAt.getTime() + 60 * 60_000)),
    priceStatus: 'SET',
    created: true,
    calendarSynced: false,
    businessAddress: null,
    googleMapsUrl: null,
    depositPaymentUrl: null,
  };
}

function recordingToolset(timezone: string) {
  const creates: CreateBookingInput[] = [];
  const reschedules: RescheduleBookingInput[] = [];
  const unexpected = () => Promise.reject(new Error('not used in this test'));
  const tools = createBookingToolset({
    tenantId: '00000000-0000-4000-8000-0000000000ea',
    timezone,
    conversationId: '00000000-0000-4000-8000-0000000000eb',
    messageId: '00000000-0000-4000-8000-0000000000ec',
    contactId: '00000000-0000-4000-8000-0000000000e4',
    correlationId: 'corr-local-time',
    bookingService: {
      create: (_tenantId, input) => {
        creates.push(input);
        return Promise.resolve(result(input.startAt ?? new Date(0)));
      },
      reschedule: (_tenantId, _bookingId, input) => {
        reschedules.push(input);
        const startAt = 'startAt' in input ? input.startAt : new Date(0);
        return Promise.resolve(result(startAt));
      },
      createCombo: unexpected,
      cancel: unexpected,
    },
    availabilityService: {
      getAvailability: unexpected,
      findAlternativeDays: unexpected,
      getComboAvailability: unexpected,
    },
    waitlistService: { create: unexpected },
  });
  return { tools, creates, reschedules };
}

describe('book_appointment takes business-local date + time (server converts to UTC)', () => {
  it('Asia/Yerevan 10:00 is stored at 06:00Z (staging bug stored 07:00Z = 11:00)', async () => {
    const { tools, creates } = recordingToolset('Asia/Yerevan');
    const r = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2026-12-21',
      time: '10:00',
      customerName: 'Anna',
    });
    expect(r.ok).toBe(true);
    expect(creates[0]?.startAt?.toISOString()).toBe('2026-12-21T06:00:00.000Z');
    expect(creates[0]?.idempotencyKey).toMatch(/:2026-12-21T10:00$/);
    // LLM-facing data is local only.
    expect(r.ok && r.data).toMatchObject({
      localDate: '2026-12-21',
      localTime: '10:00',
      localEndDate: '2026-12-21',
      localEndTime: '11:00',
    });
    expect(r.ok && r.data).not.toHaveProperty('startAt');
    expect(r.ok && r.data).not.toHaveProperty('endAt');
    // Telemetry keeps the canonical instant.
    expect(tools.lastAction()).toMatchObject({ startAt: '2026-12-21T06:00:00.000Z' });
  });

  it('Europe/Paris honours DST (+2 summer, +1 winter)', async () => {
    const { tools, creates } = recordingToolset('Europe/Paris');
    await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-07-01',
      time: '10:00',
      customerName: 'Anna',
    });
    await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-01-15',
      time: '10:00',
      customerName: 'Anna',
    });
    expect(creates.map((c) => c.startAt?.toISOString())).toEqual([
      '2027-07-01T08:00:00.000Z',
      '2027-01-15T09:00:00.000Z',
    ]);
  });

  it('rejects a spring-forward gap time with INVALID_LOCAL_TIME and never books', async () => {
    const { tools, creates } = recordingToolset('America/New_York');
    const r = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-03-14',
      time: '02:30',
      customerName: 'Anna',
    });
    expect(r).toMatchObject({ ok: false, code: 'INVALID_LOCAL_TIME' });
    expect(r.ok ? '' : r.message).toContain('does not exist');
    expect(creates).toHaveLength(0);
  });

  it('books the first occurrence of an ambiguous fall-back time', async () => {
    const { tools, creates } = recordingToolset('Europe/Paris');
    await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-10-31',
      time: '02:30',
      customerName: 'Anna',
    });
    expect(creates[0]?.startAt?.toISOString()).toBe('2027-10-31T00:30:00.000Z');
  });

  it('rejects the legacy UTC `startAt` shape', async () => {
    const { tools, creates } = recordingToolset('Asia/Yerevan');
    const r = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      startAt: '2026-12-21T07:00:00Z',
      customerName: 'Anna',
    });
    expect(r).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(creates).toHaveLength(0);
  });
});

describe('reschedule_appointment takes business-local newDate + newTime', () => {
  it('converts on the server and returns local-only data', async () => {
    const { tools, reschedules } = recordingToolset('Asia/Yerevan');
    const r = await tools.execute('reschedule_appointment', {
      bookingId: BOOKING_ID,
      newDate: '2026-12-22',
      newTime: '15:30',
    });
    expect(reschedules).toEqual([{ startAt: new Date('2026-12-22T11:30:00.000Z') }]);
    expect(r.ok && r.data).toMatchObject({
      status: 'rescheduled',
      localDate: '2026-12-22',
      localTime: '15:30',
      localEndTime: '16:30',
    });
    expect(r.ok && r.data).not.toHaveProperty('startAt');
  });

  it('forwards stay dates for multi-day', async () => {
    const { tools, reschedules } = recordingToolset('Asia/Yerevan');
    await tools.execute('reschedule_appointment', {
      bookingId: BOOKING_ID,
      newCheckInDate: '2027-01-10',
      newCheckOutDate: '2027-01-12',
    });
    expect(reschedules).toEqual([{ checkInDate: '2027-01-10', checkOutDate: '2027-01-12' }]);
  });

  it('rejects a DST gap and incomplete arguments without calling the service', async () => {
    const { tools, reschedules } = recordingToolset('Europe/Paris');
    expect(
      await tools.execute('reschedule_appointment', {
        bookingId: BOOKING_ID,
        newDate: '2027-03-28',
        newTime: '02:30',
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_LOCAL_TIME' });
    expect(
      await tools.execute('reschedule_appointment', {
        bookingId: BOOKING_ID,
        newDate: '2027-03-28',
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(reschedules).toHaveLength(0);
  });
});
