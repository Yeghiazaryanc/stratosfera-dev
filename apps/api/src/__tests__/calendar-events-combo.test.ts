import { AppError, DEFAULT_BUSINESS_HOURS, buildLocalDateMap } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import type { BookingChatContext } from '../modules/ai/llm-provider';
import { type PromptInput, buildSystemPrompt } from '../modules/ai/prompt-builder';
import { createBookingToolset } from '../modules/bookings/booking-tools';
import { calendarSyncJobId } from '../modules/bookings/calendar-sync-queue';
import { isPermanentCalendarSyncError } from '../modules/bookings/calendar-sync-worker';
import { CalendarProviderError } from '../modules/calendar/calendar-provider';
import { GoogleCalendarProvider } from '../modules/calendar/google-provider';

const GOOGLE = {
  clientId: 'cid',
  clientSecret: 'csecret',
  redirectUri: 'https://app.example.com/api/v1/integrations/google/callback',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

const QUERY = {
  calendarId: 'team@group.calendar.google.com',
  timeMin: new Date('2026-12-20T00:00:00Z'),
  timeMax: new Date('2026-12-21T00:00:00Z'),
  timezone: 'Asia/Yerevan',
};

const EVENT = {
  id: 'e1',
  status: 'confirmed',
  summary: '[Massage] Anna Petrosyan',
  start: { dateTime: '2026-12-20T10:00:00+04:00' },
  end: { dateTime: '2026-12-20T11:00:00+04:00' },
};

describe('GoogleCalendarProvider.listEvents', () => {
  it('expands recurring events in the tenant zone and follows nextPageToken', async () => {
    const urls: URL[] = [];
    const provider = new GoogleCalendarProvider({
      ...GOOGLE,
      fetchFn: (input) => {
        const url = urlOf(input);
        urls.push(url);
        return Promise.resolve(
          url.searchParams.get('pageToken') === null
            ? json({ items: [EVENT], nextPageToken: 'p2' })
            : json({
                items: [
                  {
                    id: 'e2',
                    status: 'confirmed',
                    transparency: 'transparent',
                    summary: 'CLOSED',
                    start: { date: '2026-12-20' },
                    end: { date: '2026-12-21' },
                    extendedProperties: { private: { stratosferaBookingId: 'b1' } },
                  },
                ],
              }),
        );
      },
    });
    const events = await provider.listEvents('token', QUERY);
    expect(urls).toHaveLength(2);
    const first = urls[0];
    expect(first?.pathname).toBe(
      `/calendar/v3/calendars/${encodeURIComponent(QUERY.calendarId)}/events`,
    );
    expect(first?.searchParams.get('singleEvents')).toBe('true');
    expect(first?.searchParams.get('showDeleted')).toBe('false');
    expect(first?.searchParams.get('timeZone')).toBe('Asia/Yerevan');
    expect(first?.searchParams.get('fields')).toContain('extendedProperties/private');
    expect(urls[1]?.searchParams.get('pageToken')).toBe('p2');
    expect(events).toEqual([
      {
        id: 'e1',
        status: 'confirmed',
        transparent: false,
        summary: '[Massage] Anna Petrosyan',
        start: EVENT.start,
        end: EVENT.end,
        privateProps: {},
      },
      {
        id: 'e2',
        status: 'confirmed',
        transparent: true,
        summary: 'CLOSED',
        start: { date: '2026-12-20' },
        end: { date: '2026-12-21' },
        privateProps: { stratosferaBookingId: 'b1' },
      },
    ]);
  });

  it('caps pagination instead of looping forever', async () => {
    let calls = 0;
    const provider = new GoogleCalendarProvider({
      ...GOOGLE,
      fetchFn: () => {
        calls += 1;
        return Promise.resolve(json({ items: [], nextPageToken: `p${String(calls)}` }));
      },
    });
    await expect(provider.listEvents('token', QUERY)).rejects.toMatchObject({
      kind: 'invalid_response',
    });
    expect(calls).toBe(10);
  });

  it('rejects malformed pages without echoing event titles', async () => {
    const provider = new GoogleCalendarProvider({
      ...GOOGLE,
      fetchFn: () => Promise.resolve(json({ items: [{ ...EVENT, id: 42 }] })),
    });
    const err = await provider.listEvents('token', QUERY).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarProviderError);
    expect(String(err)).not.toContain('Petrosyan');
  });

  it('maps 404/410 on update to not_found', async () => {
    const provider = new GoogleCalendarProvider({
      ...GOOGLE,
      fetchFn: () => Promise.resolve(json({ error: { code: 410 } }, 410)),
    });
    await expect(
      provider.updateEvent('token', 'primary', 'gone', {
        summary: 's',
        description: '',
        startAt: new Date('2026-12-20T06:00:00Z'),
        endAt: new Date('2026-12-20T07:00:00Z'),
        timezone: 'Asia/Yerevan',
        privateProps: {},
      }),
    ).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('writes private extended properties on insert', async () => {
    let body: unknown;
    const provider = new GoogleCalendarProvider({
      ...GOOGLE,
      fetchFn: (_input, init) => {
        body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        return Promise.resolve(json({ id: 'new-evt' }));
      },
    });
    const created = await provider.createEvent('token', 'primary', {
      summary: '[Massage] Haircut — Anna',
      description: '',
      startAt: new Date('2026-12-20T06:00:00Z'),
      endAt: new Date('2026-12-20T07:00:00Z'),
      timezone: 'Asia/Yerevan',
      privateProps: { stratosferaBookingId: 'b-1', stratosferaResourceId: 'r-1' },
    });
    expect(created.eventId).toBe('new-evt');
    expect(body).toMatchObject({
      summary: '[Massage] Haircut — Anna',
      extendedProperties: {
        private: { stratosferaBookingId: 'b-1', stratosferaResourceId: 'r-1' },
      },
    });
  });
});

describe('calendar-sync queue', () => {
  it('uses deterministic, colon-free job ids per version and sweep', () => {
    const bookingId = '00000000-0000-4000-8000-000000000001';
    expect(calendarSyncJobId(bookingId, { version: 3 })).toBe(`cal-sync-${bookingId}-v3`);
    expect(calendarSyncJobId(bookingId, { version: 3, sweep: 2 })).toBe(
      `cal-sync-${bookingId}-v3-s2`,
    );
  });

  it('stops retrying only on permanent auth/config failures', () => {
    expect(isPermanentCalendarSyncError(new CalendarProviderError('invalid_grant', 'x'))).toBe(
      true,
    );
    expect(isPermanentCalendarSyncError(new CalendarProviderError('unauthorized', 'x'))).toBe(true);
    expect(isPermanentCalendarSyncError(new AppError('CONFLICT', 'bad tz'))).toBe(true);
    expect(isPermanentCalendarSyncError(new CalendarProviderError('http_error', 'x'))).toBe(false);
    expect(isPermanentCalendarSyncError(new CalendarProviderError('timeout', 'x'))).toBe(false);
    expect(isPermanentCalendarSyncError(new Error('network'))).toBe(false);
  });
});

describe('combo tools', () => {
  const unexpected = () => Promise.reject(new Error('must not be called'));
  function tools(leadCapture = false) {
    return createBookingToolset({
      tenantId: '00000000-0000-4000-8000-0000000000a1',
      timezone: 'Asia/Yerevan',
      conversationId: '00000000-0000-4000-8000-0000000000a2',
      messageId: '00000000-0000-4000-8000-0000000000a3',
      contactId: '00000000-0000-4000-8000-0000000000a4',
      correlationId: 'corr-combo-unit',
      bookingService: {
        create: unexpected,
        createCombo: unexpected,
        reschedule: unexpected,
        cancel: unexpected,
      },
      availabilityService: {
        getAvailability: unexpected,
        findAlternativeDays: unexpected,
        getComboAvailability: unexpected,
      },
      waitlistService: { create: unexpected },
      leadCapture,
    });
  }
  const S1 = '00000000-0000-4000-8000-0000000000b1';
  const S2 = '00000000-0000-4000-8000-0000000000b2';

  it('are exposed normally and hidden in lead-capture mode', async () => {
    expect(tools().definitions.map((d) => d.name)).toEqual(
      expect.arrayContaining(['check_combo_availability', 'book_combo_appointment']),
    );
    const safe = tools(true);
    expect(safe.definitions.map((d) => d.name)).not.toContain('book_combo_appointment');
    expect(
      await safe.execute('book_combo_appointment', {
        serviceIds: [S1, S2],
        date: '2027-03-10',
        time: '10:00',
        customerName: 'Anna',
      }),
    ).toMatchObject({ ok: false, code: 'LEAD_CAPTURE_MODE' });
  });

  it.each([
    ['one service', { serviceIds: [S1], date: '2027-03-10' }],
    ['four services', { serviceIds: [S1, S2, S1, S2], date: '2027-03-10' }],
    ['a bad date', { serviceIds: [S1, S2], date: '10/03/2027' }],
  ])('rejects %s before touching any service', async (_label, args) => {
    expect(await tools().execute('check_combo_availability', args)).toMatchObject({
      ok: false,
      code: 'INVALID_ARGUMENTS',
    });
  });

  it('requires one resource per leg and an attendee for friend combos', async () => {
    const base = { serviceIds: [S1, S2], date: '2027-03-10', time: '10:00', customerName: 'A' };
    expect(
      await tools().execute('book_combo_appointment', { ...base, legResourceIds: [S1] }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(
      await tools().execute('book_combo_appointment', { ...base, forSomeoneElse: true }),
    ).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });
});

describe('prompt: date map + fresh availability', () => {
  const now = new Date('2026-12-31T20:30:00Z'); // 2027-01-01 00:30 in Yerevan
  const booking: BookingChatContext = {
    bookingMode: 'HOURLY',
    today: '2027-01-01',
    nowLocal: 'Friday, 2027-01-01 00:30',
    dateMap: buildLocalDateMap(now, 'Asia/Yerevan'),
    customerName: null,
    upcomingBookings: [],
    businessAddress: null,
    googleMapsUrl: null,
  };
  const base: PromptInput = {
    businessName: 'Spa',
    personaName: 'Lilit',
    toneOfVoice: 'friendly_professional',
    supportedLanguages: ['en'],
    systemPromptOverride: null,
    fallbackMessage: null,
    timezone: 'Asia/Yerevan',
    businessHours: DEFAULT_BUSINESS_HOURS,
    isAfterHours: false,
    services: [],
    knowledgeChunks: [],
  };

  it('renders the 7-day map right below Now: in booking mode', () => {
    const prompt = buildSystemPrompt({ ...base, booking });
    const nowLine = prompt.indexOf('- Now: Friday, 2027-01-01 00:30');
    const map = prompt.indexOf('- DATE MAP');
    expect(nowLine).toBeGreaterThan(-1);
    expect(map).toBeGreaterThan(nowLine);
    expect(prompt.slice(nowLine, map).split('\n')).toHaveLength(2); // directly below
    expect(prompt).toContain('  Today: Friday 2027-01-01');
    expect(prompt).toContain('  Tomorrow: Saturday 2027-01-02');
    expect(prompt).toContain('  In 6 days: Thursday 2027-01-07');
    expect(prompt).toContain('FRESH AVAILABILITY');
    expect(prompt).toContain('check_combo_availability');
  });

  it('renders the map in lead-capture mode too', () => {
    const prompt = buildSystemPrompt({ ...base, booking, calendarLeadCaptureMode: true });
    expect(prompt).toContain('  Tomorrow: Saturday 2027-01-02');
  });
});
