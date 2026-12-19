import { DEFAULT_BUSINESS_HOURS } from '@stratosfera/shared';
import { AppError } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../modules/ai/prompt-builder';
import { CalendarUnavailableError } from '../modules/bookings/booking-errors';
import { createBookingToolset } from '../modules/bookings/booking-tools';

const SERVICE_ID = '00000000-0000-4000-8000-0000000000e1';
const BOOKING_ID = '00000000-0000-4000-8000-0000000000e2';

function toolset() {
  const calls: string[] = [];
  const reject = (name: string, err: Error) => () => {
    calls.push(name);
    return Promise.reject(err);
  };
  const tools = createBookingToolset({
    tenantId: '00000000-0000-4000-8000-0000000000ea',
    timezone: 'Asia/Yerevan',
    conversationId: '00000000-0000-4000-8000-0000000000eb',
    messageId: '00000000-0000-4000-8000-0000000000ec',
    contactId: '00000000-0000-4000-8000-0000000000ed',
    correlationId: 'corr-fail-closed',
    bookingService: {
      create: reject('create', new Error('create must not be called')),
      createCombo: reject('createCombo', new Error('createCombo must not be called')),
      reschedule: reject('reschedule', new Error('reschedule must not be called')),
      // Cancelling needs no calendar read, so it still reaches the service.
      cancel: reject('cancel', new AppError('NOT_FOUND', 'Booking not found')),
    },
    availabilityService: {
      getAvailability: reject('getAvailability', new CalendarUnavailableError(false)),
      findAlternativeDays: reject('findAlternativeDays', new Error('unexpected')),
      getComboAvailability: reject('getComboAvailability', new Error('unexpected')),
    },
    waitlistService: { create: reject('waitlist', new Error('unexpected')) },
  });
  return { tools, calls };
}

describe('Google Calendar fail-closed (per-turn latch)', () => {
  it('maps CalendarUnavailableError to CALENDAR_UNAVAILABLE with a lead-capture next step', async () => {
    const { tools } = toolset();
    const result = await tools.execute('check_availability', {
      serviceId: SERVICE_ID,
      date: '2027-03-10',
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'CALENDAR_UNAVAILABLE',
      nextStep: 'lead_capture',
    });
  });

  it('short-circuits later calendar tools in the same turn without touching Google again', async () => {
    const { tools, calls } = toolset();
    await tools.execute('check_availability', { serviceId: SERVICE_ID, date: '2027-03-10' });
    const again = await tools.execute('check_availability', {
      serviceId: SERVICE_ID,
      date: '2027-03-11',
    });
    const book = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      date: '2027-03-10',
      time: '10:30',
      customerName: 'Anna',
    });
    expect(again).toMatchObject({ code: 'CALENDAR_UNAVAILABLE' });
    expect(book).toMatchObject({ code: 'CALENDAR_UNAVAILABLE' });
    expect(calls).toEqual(['getAvailability']);
  });

  it('keeps cancel_appointment available while latched', async () => {
    const { tools, calls } = toolset();
    await tools.execute('check_availability', { serviceId: SERVICE_ID, date: '2027-03-10' });
    const cancel = await tools.execute('cancel_appointment', { bookingId: BOOKING_ID });
    expect(cancel).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(calls).toEqual(['getAvailability', 'cancel']);
  });

  it('CalendarUnavailableError is a 503 SERVICE_UNAVAILABLE envelope error', () => {
    const transient = new CalendarUnavailableError(false);
    const lost = new CalendarUnavailableError(true);
    expect(transient).toBeInstanceOf(AppError);
    expect(transient.code).toBe('SERVICE_UNAVAILABLE');
    expect(transient.authLost).toBe(false);
    expect(lost.authLost).toBe(true);
    expect(lost.message).not.toBe(transient.message);
  });
});

describe('Wave 2 prompt rules', () => {
  const prompt = buildSystemPrompt({
    businessName: 'Smile Dental',
    personaName: 'Lilit',
    toneOfVoice: 'friendly_professional',
    supportedLanguages: ['en', 'hy'],
    systemPromptOverride: null,
    fallbackMessage: null,
    timezone: 'Asia/Yerevan',
    businessHours: DEFAULT_BUSINESS_HOURS,
    isAfterHours: false,
    services: [],
    knowledgeChunks: [],
    booking: {
      bookingMode: 'HOURLY',
      today: '2026-12-19',
      nowLocal: 'Saturday, 2026-12-19 12:00',
      customerName: null,
      upcomingBookings: [],
      businessAddress: null,
      googleMapsUrl: null,
    },
  });

  it('tells the AI to honor [Staff reply] turns without echoing the marker', () => {
    expect(prompt).toContain('[Staff reply]');
  });

  it('switches to safe lead capture on CALENDAR_UNAVAILABLE', () => {
    expect(prompt).toContain('CALENDAR_UNAVAILABLE');
    expect(prompt).toMatch(/CALENDAR_UNAVAILABLE[^\n]*request_human_handoff/);
  });
});
