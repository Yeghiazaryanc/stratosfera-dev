import { DEFAULT_BUSINESS_HOURS } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import type { BookingChatContext, CatalogService } from '../modules/ai/llm-provider';
import { type PromptInput, buildSystemPrompt } from '../modules/ai/prompt-builder';
import { localNowLabel } from '../modules/conversation/ai-turn-engine';

const SERVICES: CatalogService[] = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'Teeth cleaning',
    description: null,
    durationMinutes: 45,
    priceMinor: 2_500,
    priceStatus: 'SET',
    currency: 'USD',
  },
];

const BOOKING: BookingChatContext = {
  bookingMode: 'HOURLY',
  today: '2026-12-19',
  nowLocal: 'Saturday, 2026-12-19 12:00',
  customerName: null,
  upcomingBookings: [],
  businessAddress: null,
  googleMapsUrl: null,
};

const BASE: PromptInput = {
  businessName: 'Smile Dental',
  personaName: 'Lilit',
  toneOfVoice: 'friendly_professional',
  supportedLanguages: ['en', 'hy', 'ru'],
  systemPromptOverride: null,
  fallbackMessage: null,
  timezone: 'Asia/Yerevan',
  businessHours: DEFAULT_BUSINESS_HOURS,
  isAfterHours: false,
  services: SERVICES,
  knowledgeChunks: [],
};

describe('buildSystemPrompt — price status in the catalog', () => {
  it('never renders an UNSET price as 0 and marks FREE services as free', () => {
    const base: CatalogService = {
      id: '00000000-0000-4000-8000-0000000000b2',
      name: 'Whitening',
      description: null,
      durationMinutes: 45,
      priceMinor: 0,
      priceStatus: 'UNSET',
      currency: 'USD',
    };
    const prompt = buildSystemPrompt({
      ...BASE,
      services: [
        ...SERVICES,
        base,
        {
          ...base,
          id: '00000000-0000-4000-8000-0000000000b3',
          name: 'Check-up',
          priceStatus: 'FREE',
        },
      ],
    });
    expect(prompt).toContain('- Whitening: price to be confirmed by the team, 45 min');
    expect(prompt).toContain('- Check-up: free, 45 min');
    expect(prompt).not.toMatch(/Whitening: \$0/);
    expect(prompt).toContain('hasUnsetPrice');
  });
});

describe('buildSystemPrompt — production messaging rules', () => {
  it('forbids markdown and asks for plain text in messengers', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('MESSAGING FORMAT (WhatsApp / Instagram Direct)');
    expect(prompt).toContain('clean plain text only');
    expect(prompt).toMatch(/NEVER use markdown formatting symbols: no #, \*, \*\*, backticks/);
    expect(prompt).not.toContain('brief list');
  });

  it('presents an honest 24/7 digital-assistant identity and never closes the chat', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('24/7 digital assistant of "Smile Dental"');
    expect(prompt).toMatch(/AI, a bot or a robot/);
    expect(prompt).toContain('NEVER CLOSE THE CHAT');
    expect(prompt).toContain('end every reply with a clear next step or question');
  });

  it('declines off-topic requests and puts value before price (once, generically)', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('OFF-TOPIC: politely decline topics unrelated to this business');
    expect(prompt).toContain('VALUE BEFORE PRICE: never send a bare price');
    expect(prompt.match(/VALUE BEFORE PRICE/g)).toHaveLength(1);
  });

  it('states the real reminder timing, deposit policy and the 2-slot reschedule flow', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).toContain('Automated reminders go out 24 hours and 2 hours before the visit');
    expect(prompt).toContain(
      'confirmed only after the deposit is paid or the link is an optional prepayment',
    );
    expect(prompt).toMatch(/RESCHEDULE \/ CANCEL:[\s\S]*immediately offer 2 new slots/);
    expect(prompt).not.toMatch(/priority waitlist|VIP plan/i);
  });

  it('adds Choice Close, Book First / Clarify Later and referral tagging with booking tools', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).toContain('CHOICE CLOSE');
    expect(prompt).toContain('at most 2 `suggestedSlots`');
    expect(prompt).toContain('or the single one if only 1 exists');
    expect(prompt).toContain('never invent a slot not returned by check_availability');
    expect(prompt).toContain('MORE TIMES');
    expect(prompt).toMatch(/`preferredTime`, `afterTime` and\/or `beforeTime`/);
    expect(prompt).toContain('BOOK FIRST, CLARIFY LATER');
    expect(prompt).toMatch(/do NOT hand off[\s\S]*add the question to the booking `notes`/);
    expect(prompt).toContain('`[Friend / Referral: <referrer name>]`');
  });

  it('tells the model to keep the requester in customer fields when booking for someone else', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).toContain('BOOKING FOR SOMEONE ELSE');
    expect(prompt).toContain('`forSomeoneElse: true`');
    expect(prompt).toContain('`attendeeName`');
    expect(prompt).toMatch(/Never put the other person's name or phone into the customer fields/);
  });

  it('omits booking-tool rules when booking is disabled', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).not.toContain('CHOICE CLOSE');
    expect(prompt).not.toContain('[Friend / Referral');
  });

  it('keeps Armenian replies in Armenian script', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toMatch(/ALWAYS reply in clean, correct Armenian script/);
    expect(prompt).toMatch(/Armenian replies stay strictly in Armenian script/);
  });

  it('gives the model business-local time only: weekday + timezone, local upcoming bookings', () => {
    const prompt = buildSystemPrompt({
      ...BASE,
      timezone: 'Asia/Yerevan',
      booking: {
        ...BOOKING,
        upcomingBookings: [
          {
            id: '00000000-0000-4000-8000-0000000000f1',
            serviceName: 'Haircut',
            resourceName: 'Chair 1',
            localDate: '2026-12-21',
            localTime: '10:00',
            localEndDate: '2026-12-21',
            localEndTime: '11:00',
            bookingMode: 'HOURLY',
          },
        ],
      },
    });
    expect(prompt).toContain('Now: Saturday, 2026-12-19 12:00 (Asia/Yerevan)');
    expect(prompt).toContain('Haircut with Chair 1, 2026-12-21 10:00–11:00');
    expect(prompt).toContain('Never convert to or from UTC');
    expect(prompt).toContain('`localDate` / `localTime`');
    expect(prompt).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(prompt).not.toContain('startAt');
  });

  it('formats "now" with weekday in the tenant timezone', () => {
    // 2026-12-19T13:54Z = Saturday 17:54 in Yerevan (UTC+4).
    expect(localNowLabel(new Date('2026-12-19T13:54:00Z'), 'Asia/Yerevan')).toBe(
      'Saturday, 2026-12-19 17:54',
    );
    // 2026-12-19T23:30Z is already Sunday in Yerevan.
    expect(localNowLabel(new Date('2026-12-19T23:30:00Z'), 'Asia/Yerevan')).toBe(
      'Sunday, 2026-12-20 03:30',
    );
  });

  it('always includes the Arabic dialect rule (replies mirror any language)', () => {
    expect(buildSystemPrompt(BASE)).toContain('ARABIC:');
    const prompt = buildSystemPrompt({ ...BASE, supportedLanguages: ['en', 'ar'] });
    expect(prompt).toContain('ARABIC:');
    expect(prompt).toMatch(/regional dialects \(Gulf, Levantine, Egyptian, Maghrebi\)/);
    expect(prompt).toContain('Arabic (العربية, incl. regional dialects)');
  });

  it('describes STT input and switches the reply rule on voiceReplyEnabled', () => {
    const text = buildSystemPrompt(BASE);
    expect(text).toContain('speech-to-text transcripts');
    expect(text).toContain('Reply with concise written text.');
    expect(text).not.toContain('Voice replies are ACTIVE');
    expect(buildSystemPrompt({ ...BASE, voiceReplyEnabled: false })).toBe(text);

    const voice = buildSystemPrompt({ ...BASE, voiceReplyEnabled: true });
    expect(voice).toContain('Voice replies are ACTIVE');
    expect(voice).not.toContain('Reply with concise written text.');
  });

  it('limits human handoff to explicit requests, upset clients and media needing review', () => {
    const prompt = buildSystemPrompt({ ...BASE, humanHandoffAvailable: true });
    expect(prompt).toContain('explicitly asks for a human');
    expect(prompt).toContain('upset or complaining');
    expect(prompt).toContain('image, file, receipt or lab result that needs human review');
    expect(prompt).toContain('minor details missing from the knowledge base');
  });

  it('is deterministic for identical input', () => {
    const input = {
      ...BASE,
      booking: BOOKING,
      humanHandoffAvailable: true,
      voiceReplyEnabled: true,
    };
    expect(buildSystemPrompt(input)).toBe(buildSystemPrompt(input));
  });
});

describe('buildSystemPrompt — duplicate guard & Safe Lead-Capture Mode', () => {
  it('tells the AI how to handle DUPLICATE_BOOKING', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).toContain('returns DUPLICATE_BOOKING');
    expect(prompt).toContain('`existingBooking`');
    expect(prompt).toMatch(/reschedule it or pick a different time/);
  });

  it('switches to lead capture: no confirmations, collect details, hand off', () => {
    const prompt = buildSystemPrompt({
      ...BASE,
      booking: BOOKING,
      humanHandoffAvailable: true,
      calendarLeadCaptureMode: true,
    });
    expect(prompt).toContain('BOOKING — SAFE LEAD CAPTURE');
    expect(prompt).toMatch(/NEVER confirm, promise or imply that a specific time is booked/);
    expect(prompt).toMatch(
      /desired service, preferred date and time, the customer’s full name, and a phone \/ WhatsApp number or email/,
    );
    expect(prompt).toMatch(/call request_human_handoff once with a reason that lists them/);
    // The handoff rule explicitly permits submitting the lead (no contradiction).
    expect(prompt).toContain(
      'or (4) to submit a collected booking lead as described in BOOKING — SAFE LEAD CAPTURE',
    );
    // Full booking-tool rules are gone.
    expect(prompt).not.toContain('BOOKING TOOLS (you CAN book)');
    expect(prompt).not.toContain('CHOICE CLOSE');
    expect(prompt).not.toContain('book_appointment');
  });

  it('keeps full booking rules (and the 3-trigger handoff) by default', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING, humanHandoffAvailable: true });
    expect(prompt).toContain('BOOKING TOOLS (you CAN book)');
    expect(prompt).not.toContain('SAFE LEAD CAPTURE');
    expect(prompt).toContain('or (3) the customer sends an image, file, receipt or lab result');
    expect(prompt).not.toContain('(4) to submit a collected booking lead');
  });
});
