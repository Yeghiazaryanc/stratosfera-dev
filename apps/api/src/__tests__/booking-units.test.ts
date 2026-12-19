import type { BookingDto } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { redactUrl } from '../middleware/request-logger';
import {
  type LlmGenerateInput,
  type LlmToolResult,
  type LlmToolset,
  MAX_TOOL_ROUNDS,
} from '../modules/ai/llm-provider';
import {
  detectBookingIntent,
  parseDate,
  parseName,
  parsePartySize,
  parsePhone,
  parseTime,
} from '../modules/ai/mock-booking';
import { OpenAiLlmProvider } from '../modules/ai/openai-provider';
import { createBookingToolset } from '../modules/bookings/booking-tools';
import type { BookingResult, CreateBookingInput } from '../modules/bookings/booking.service';
import { planReminders, reminderJobId } from '../modules/bookings/reminder-queue';
import { CalendarProviderError } from '../modules/calendar/calendar-provider';
import { GoogleCalendarProvider } from '../modules/calendar/google-provider';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { createOAuthStateSigner, deriveOAuthStateKey } from '../modules/calendar/oauth-state';

describe('OAuth state signer', () => {
  const signer = createOAuthStateSigner(
    deriveOAuthStateKey(new TextEncoder().encode('k'.repeat(40))),
  );

  it('verifies its own states and rejects tampering or foreign keys', () => {
    const { nonce, state } = signer.create();
    expect(signer.verify(state)).toBe(nonce);
    const tampered = `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`;
    expect(signer.verify(tampered)).toBeNull();
    expect(signer.verify(nonce)).toBeNull();
    expect(signer.verify(`${nonce}.x.y`)).toBeNull();
    const other = createOAuthStateSigner(
      deriveOAuthStateKey(new TextEncoder().encode('z'.repeat(40))),
    );
    expect(other.verify(state)).toBeNull();
  });
});

describe('request URL redaction', () => {
  it('redacts OAuth code and state query params', () => {
    expect(redactUrl('/api/v1/integrations/google/callback?state=abc.def&code=4/0Ab')).toBe(
      '/api/v1/integrations/google/callback?state=[REDACTED]&code=[REDACTED]',
    );
  });
});

describe('reminder planning', () => {
  const now = Date.parse('2026-12-14T06:00:00Z');

  it('schedules 24h and 2h reminders and skips past ones', () => {
    expect(planReminders(new Date('2026-12-16T06:00:00Z'), now)).toEqual([
      { kind: '24h', delayMs: 24 * 3_600_000 },
      { kind: '2h', delayMs: 46 * 3_600_000 },
    ]);
    expect(planReminders(new Date('2026-12-14T12:00:00Z'), now)).toEqual([
      { kind: '2h', delayMs: 4 * 3_600_000 },
    ]);
    expect(planReminders(new Date('2026-12-14T07:00:00Z'), now)).toEqual([]);
  });

  it('uses deterministic, colon-free job ids', () => {
    expect(reminderJobId('b1', '24h')).toBe('reminder-b1-24h');
    expect(reminderJobId('b1', '2h')).not.toContain(':');
  });
});

describe('mock booking NLU (HY / translit / RU / EN)', () => {
  const today = '2026-12-14';

  it('detects intents, cancel/reschedule winning over book', () => {
    expect(detectBookingIntent('uzum em grancvel kanaci sanrvacq vaxy 15:00, anuns Anna e')).toBe(
      'book',
    );
    expect(detectBookingIntent('book table for 4 tomorrow 19:00')).toBe('book');
    expect(detectBookingIntent('cancel my booking')).toBe('cancel');
    expect(detectBookingIntent('Отмените мою запись')).toBe('cancel');
    expect(detectBookingIntent('կարո՞ղ եմ տեղափոխել գրանցումս 16:00')).toBe('reschedule');
    expect(detectBookingIntent('barev, gner@ inchqan en?')).toBeNull();
  });

  it('parses dates, times, names, party size and phones', () => {
    expect(parseDate('vaxy 15:00', today)).toBe('2026-12-15');
    expect(parseDate('завтра в 19:00', today)).toBe('2026-12-15');
    expect(parseDate('послезавтра', today)).toBe('2026-12-16');
    expect(parseDate('այսօր', today)).toBe('2026-12-14');
    expect(parseDate('on 2026-12-20 please', today)).toBe('2026-12-20');
    expect(parseDate('sometime', today)).toBeNull();
    expect(parseTime('vaxy 15:00')).toBe('15:00');
    expect(parseTime('at 9.30')).toBe('09:30');
    expect(parseTime('no time here 2026-12-20')).toBeNull();
    expect(parseName('anuns Anna e')).toBe('Anna');
    expect(parseName('Меня зовут ольга')).toBe('Ольга');
    expect(parseName('My name is JOHN')).toBe('John');
    expect(parsePartySize('book table for 4 tomorrow')).toBe(4);
    expect(parsePartySize('столик на 6 человек')).toBe(6);
    expect(parsePhone('my number +374 99 123-456')).toBe('+37499123456');
  });
});

describe('MockCalendarProvider', () => {
  it('returns deterministic calendars, a local lunch block and stable event ids', async () => {
    const provider = new MockCalendarProvider();
    expect(provider.buildAuthorizationUrl('s.t')).toBe(
      '/api/v1/integrations/google/callback?state=s.t&code=mock-auth-code',
    );
    const events = await provider.listEvents('token', {
      calendarId: 'primary',
      timeMin: new Date('2026-12-15T00:00:00+04:00'),
      timeMax: new Date('2026-12-16T00:00:00+04:00'),
      timezone: 'Asia/Yerevan',
    });
    expect(events.find((e) => e.id === 'mock_lunch_2026-12-15')).toMatchObject({
      summary: 'Lunch',
      transparent: false,
      start: { dateTime: '2026-12-15T09:00:00.000Z' },
      end: { dateTime: '2026-12-15T10:00:00.000Z' },
    });
    expect(
      await provider.listEvents('token', {
        calendarId: 'room-2',
        timeMin: new Date('2026-12-15T00:00:00+04:00'),
        timeMax: new Date('2026-12-16T00:00:00+04:00'),
        timezone: 'Asia/Yerevan',
      }),
    ).toEqual([]);
    const event = {
      summary: 'Haircut — Anna',
      description: '',
      startAt: new Date('2026-12-15T06:00:00Z'),
      endAt: new Date('2026-12-15T07:00:00Z'),
      timezone: 'Asia/Yerevan',
      privateProps: {},
    };
    const a = await provider.createEvent('t', 'primary', event);
    const b = await provider.createEvent('t', 'primary', event);
    expect(a.eventId).toMatch(/^mock_evt_[0-9a-f-]{36}$/);
    expect(a).toEqual(b);
  });
});

describe('GoogleCalendarProvider (injected fetch)', () => {
  const base = {
    clientId: 'cid',
    clientSecret: 'csecret',
    redirectUri: 'https://app.example.com/api/v1/integrations/google/callback',
  };

  it('maps invalid_grant on refresh to a typed error', async () => {
    const provider = new GoogleCalendarProvider({
      ...base,
      fetchFn: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    });
    await expect(provider.refreshAccessToken('rt')).rejects.toMatchObject({
      name: 'CalendarProviderError',
      kind: 'invalid_grant',
    });
  });

  it('builds an offline-consent authorization URL with the state', () => {
    const url = new URL(new GoogleCalendarProvider(base).buildAuthorizationUrl('nonce.sig'));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('state')).toBe('nonce.sig');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe(base.redirectUri);
  });

  it('validates token responses strictly', async () => {
    const provider = new GoogleCalendarProvider({
      ...base,
      fetchFn: () => Promise.resolve(new Response(JSON.stringify({ nope: true }), { status: 200 })),
    });
    await expect(provider.exchangeCode('code')).rejects.toBeInstanceOf(CalendarProviderError);
  });
});

function bodyText(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new Error('expected a JSON string body');
  return init.body;
}

describe('OpenAiLlmProvider tool loop', () => {
  function completion(message: { content: string | null; tool_calls?: unknown[] }) {
    return new Response(
      JSON.stringify({
        model: 'gpt-4o-mini',
        choices: [{ message }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const toolCall = (id: string) => ({
    id,
    type: 'function',
    function: { name: 'check_availability', arguments: '{"serviceId":"x"}' },
  });

  function input(tools: LlmToolset): LlmGenerateInput {
    return {
      model: 'gpt-4o-mini',
      temperature: 0.3,
      maxTokens: 300,
      systemPrompt: 'sys',
      history: [],
      userMessage: 'book me tomorrow',
      context: {
        businessName: 'Aura',
        personaName: 'Ani',
        supportedLanguages: ['en'],
        services: [],
        timezone: 'Asia/Yerevan',
        businessHours: {
          mon: { enabled: false, open: '09:00', close: '18:00' },
          tue: { enabled: false, open: '09:00', close: '18:00' },
          wed: { enabled: false, open: '09:00', close: '18:00' },
          thu: { enabled: false, open: '09:00', close: '18:00' },
          fri: { enabled: false, open: '09:00', close: '18:00' },
          sat: { enabled: false, open: '09:00', close: '18:00' },
          sun: { enabled: false, open: '09:00', close: '18:00' },
        },
        isAfterHours: false,
        fallbackMessage: null,
        knowledgeChunks: [],
      },
      tools,
    };
  }

  function recordingTools(): LlmToolset & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
      calls,
      definitions: [
        { name: 'check_availability', description: 'd', parameters: { type: 'object' } },
      ],
      execute(_name, args): Promise<LlmToolResult> {
        calls.push(args);
        return Promise.resolve({ ok: true, data: { slots: [] } });
      },
    };
  }

  it('runs tool calls, sums usage and returns the final text', async () => {
    const bodies: unknown[] = [];
    const responses = [
      completion({ content: null, tool_calls: [toolCall('c1')] }),
      completion({ content: 'Free at 15:00' }),
    ];
    const provider = new OpenAiLlmProvider({
      apiKey: 'k',
      baseUrl: 'https://api.example.com/v1',
      fetchFn: (_url, init) => {
        bodies.push(JSON.parse(bodyText(init)));
        const next = responses.shift();
        if (next === undefined) throw new Error('unexpected call');
        return Promise.resolve(next);
      },
    });
    const tools = recordingTools();
    const out = await provider.generateReply(input(tools), new AbortController().signal);
    expect(out).toMatchObject({
      text: 'Free at 15:00',
      toolRounds: 1,
      promptTokens: 200,
      completionTokens: 20,
    });
    expect(tools.calls).toEqual([{ serviceId: 'x' }]);
    expect(JSON.stringify(bodies[1])).toContain('"role":"tool"');
  });

  it('after the round limit makes one final call without tools', async () => {
    const bodies: { tools?: unknown }[] = [];
    let n = 0;
    const provider = new OpenAiLlmProvider({
      apiKey: 'k',
      baseUrl: 'https://api.example.com/v1',
      fetchFn: (_url, init) => {
        const body = JSON.parse(bodyText(init)) as { tools?: unknown };
        bodies.push(body);
        n += 1;
        // The model keeps asking for tools; the final tool-free call answers.
        return Promise.resolve(
          body.tools === undefined
            ? completion({ content: 'Here is what I found.' })
            : completion({ content: null, tool_calls: [toolCall(`c${String(n)}`)] }),
        );
      },
    });
    const out = await provider.generateReply(input(recordingTools()), new AbortController().signal);
    expect(out.text).toBe('Here is what I found.');
    expect(out.toolRounds).toBe(MAX_TOOL_ROUNDS);
    expect(bodies).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(bodies.at(-1)?.tools).toBeUndefined();
  });

  it('never returns empty text after tools ran (clean fallback)', async () => {
    const provider = new OpenAiLlmProvider({
      apiKey: 'k',
      baseUrl: 'https://api.example.com/v1',
      fetchFn: (_url, init) => {
        const body = JSON.parse(bodyText(init)) as { tools?: unknown };
        return Promise.resolve(
          body.tools === undefined
            ? completion({ content: null })
            : completion({ content: null, tool_calls: [toolCall('c')] }),
        );
      },
    });
    const out = await provider.generateReply(input(recordingTools()), new AbortController().signal);
    expect(out.text.length).toBeGreaterThan(10);
  });
});

describe('booking tools', () => {
  const SERVICE_ID = '00000000-0000-4000-8000-000000000001';
  const booking: BookingDto = {
    id: '00000000-0000-4000-8000-000000000002',
    status: 'CONFIRMED',
    bookingMode: 'MULTI_DAY',
    serviceId: SERVICE_ID,
    serviceName: 'Standard double',
    resourceId: '00000000-0000-4000-8000-000000000003',
    resourceName: 'Room 101',
    resourceKind: 'ROOM',
    contactId: '00000000-0000-4000-8000-000000000004',
    customerName: 'Anna',
    customerPhone: null,
    customerEmail: null,
    conversationId: null,
    startAt: '2027-01-10T10:00:00.000Z',
    endAt: '2027-01-12T08:00:00.000Z',
    partySize: null,
    adultsCount: 2,
    childrenCount: 1,
    quantity: 1,
    comboGroupId: null,
    comboPosition: null,
    estimatedValueMinor: 100_000,
    currency: 'AMD',
    isAfterHoursBooking: false,
    bookedBy: 'AI',
    calendarSyncStatus: 'NOT_CONNECTED',
    notes: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  };

  function toolsetRecording() {
    const inputs: CreateBookingInput[] = [];
    const unexpected = () => Promise.reject(new Error('not used in this test'));
    const tools = createBookingToolset({
      tenantId: '00000000-0000-4000-8000-00000000000a',
      timezone: 'Asia/Yerevan',
      conversationId: '00000000-0000-4000-8000-00000000000b',
      messageId: '00000000-0000-4000-8000-00000000000c',
      contactId: booking.contactId,
      correlationId: 'corr-tools',
      bookingService: {
        create: (_tenantId, input) => {
          inputs.push(input);
          const result: BookingResult = {
            booking,
            priceStatus: 'SET',
            created: true,
            calendarSynced: false,
            businessAddress: null,
            googleMapsUrl: null,
            depositPaymentUrl: 'https://pay.example.com/deposit',
          };
          return Promise.resolve(result);
        },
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
    });
    return { tools, inputs };
  }

  it('forwards adults and children of a multi-day stay to the booking service', async () => {
    const { tools, inputs } = toolsetRecording();
    const result = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      checkInDate: '2027-01-10',
      checkOutDate: '2027-01-12',
      adultsCount: 2,
      childrenCount: 1,
      customerName: 'Anna',
    });
    expect(result.ok).toBe(true);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      checkInDate: '2027-01-10',
      checkOutDate: '2027-01-12',
      adultsCount: 2,
      childrenCount: 1,
    });
    expect(tools.lastAction()).toMatchObject({ action: 'booked', bookingMode: 'MULTI_DAY' });
  });

  it('rejects invalid guest counts without calling the booking service', async () => {
    const { tools, inputs } = toolsetRecording();
    const result = await tools.execute('book_appointment', {
      serviceId: SERVICE_ID,
      checkInDate: '2027-01-10',
      checkOutDate: '2027-01-12',
      adultsCount: 0,
      customerName: 'Anna',
    });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
    expect(inputs).toHaveLength(0);
  });
});
