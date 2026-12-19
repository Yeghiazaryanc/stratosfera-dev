import { describe, expect, it } from 'vitest';
import { DuplicateBookingError } from '../modules/bookings/booking-errors';
import { LEAD_CAPTURE_TOOL_NAMES, createBookingToolset } from '../modules/bookings/booking-tools';
import type { BookingService } from '../modules/bookings/booking.service';
import { isCalendarLeadCaptureMode } from '../modules/conversation/ai-turn-engine';

const SERVICE_ID = '00000000-0000-4000-8000-0000000000d1';
const EXISTING_ID = '00000000-0000-4000-8000-0000000000d2';

function toolset(opts: { leadCapture?: boolean; create?: BookingService['create'] }) {
  const calls: string[] = [];
  const unexpected = (name: string) => () => {
    calls.push(name);
    return Promise.reject(new Error(`${name} must not be called`));
  };
  const tools = createBookingToolset({
    tenantId: '00000000-0000-4000-8000-0000000000da',
    timezone: 'Asia/Yerevan',
    conversationId: '00000000-0000-4000-8000-0000000000db',
    messageId: '00000000-0000-4000-8000-0000000000dc',
    contactId: '00000000-0000-4000-8000-0000000000dd',
    correlationId: 'corr-guards',
    bookingService: {
      create:
        opts.create ??
        (() => {
          calls.push('create');
          return Promise.reject(new Error('create must not be called'));
        }),
      createCombo: unexpected('createCombo'),
      reschedule: unexpected('reschedule'),
      cancel: unexpected('cancel'),
    },
    availabilityService: {
      getAvailability: unexpected('getAvailability'),
      findAlternativeDays: unexpected('findAlternativeDays'),
      getComboAvailability: unexpected('getComboAvailability'),
    },
    waitlistService: { create: unexpected('waitlist') },
    ...(opts.leadCapture !== undefined && { leadCapture: opts.leadCapture }),
  });
  return { tools, calls };
}

describe('book_appointment duplicate guard (tool mapping)', () => {
  it('returns DUPLICATE_BOOKING with the existing booking in local time', async () => {
    const { tools } = toolset({
      create: () =>
        Promise.reject(
          new DuplicateBookingError({
            id: EXISTING_ID,
            serviceName: 'Haircut',
            resourceName: 'Chair 1',
            // 10:00–11:00 Asia/Yerevan (UTC+4).
            startAt: new Date('2027-03-10T06:00:00.000Z'),
            endAt: new Date('2027-03-10T07:00:00.000Z'),
          }),
        ),
    });
    const result = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-03-10',
      time: '10:30',
      customerName: 'Anna',
    });
    expect(result).toEqual({
      ok: false,
      code: 'DUPLICATE_BOOKING',
      message: 'You already have a booking at this time',
      existingBooking: {
        id: EXISTING_ID,
        serviceName: 'Haircut',
        resourceName: 'Chair 1',
        localDate: '2027-03-10',
        localTime: '10:00',
        localEndDate: '2027-03-10',
        localEndTime: '11:00',
      },
    });
    expect(tools.lastAction()).toMatchObject({ action: 'conflict' });
  });
});

describe('Safe Lead-Capture toolset', () => {
  it('exposes only cancel_appointment', () => {
    const { tools } = toolset({ leadCapture: true });
    expect(tools.definitions.map((d) => d.name)).toEqual([...LEAD_CAPTURE_TOOL_NAMES]);
    expect(tools.definitions.map((d) => d.name)).toEqual(['cancel_appointment']);
  });

  it.each(['check_availability', 'book_appointment', 'reschedule_appointment', 'join_waitlist'])(
    'refuses %s without touching any service',
    async (name) => {
      const { tools, calls } = toolset({ leadCapture: true });
      const result = await tools.execute(name, {
        serviceId: SERVICE_ID,
        date: '2027-03-10',
        time: '10:00',
        customerName: 'Anna',
      });
      expect(result).toMatchObject({ ok: false, code: 'LEAD_CAPTURE_MODE' });
      expect(calls).toEqual([]);
    },
  );

  it('keeps the full toolset outside lead capture', () => {
    const { tools } = toolset({});
    expect(tools.definitions.map((d) => d.name)).toEqual(
      expect.arrayContaining(['check_availability', 'book_appointment', 'cancel_appointment']),
    );
  });
});

describe('isCalendarLeadCaptureMode', () => {
  it('is on only for live channels without a connected calendar', () => {
    expect(isCalendarLeadCaptureMode({ mode: 'sandbox' })).toBe(false);
    expect(isCalendarLeadCaptureMode({ mode: 'live', calendarConnected: true })).toBe(false);
    expect(isCalendarLeadCaptureMode({ mode: 'live', calendarConnected: false })).toBe(true);
  });
});
