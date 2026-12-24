import { DEFAULT_BUSINESS_HOURS, buildLocalDateMap } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import type { BookingChatContext, CatalogService } from '../modules/ai/llm-provider';
import {
  PHOTO_NOTE_PREFIX,
  type PromptInput,
  buildSystemPrompt,
  buildVisionPrompt,
  formatPhotoNote,
} from '../modules/ai/prompt-builder';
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

  it('treats the Vision photo description as seen, never "cannot see images"', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('PHOTOS:');
    expect(prompt).toContain(`"${PHOTO_NOTE_PREFIX} ...]"`);
    expect(prompt).toContain('Treat that description as what you see directly in the photo');
    expect(prompt).toContain('NEVER say you cannot see, open or view images');
    expect(prompt).toContain(
      'never ask the customer to describe what the description already covers',
    );
    // The photo rules sit right after the voice rules.
    expect(prompt.indexOf('PHOTOS:')).toBeGreaterThan(prompt.indexOf('VOICE MESSAGES:'));
    expect(prompt.indexOf('PHOTOS:')).toBeLessThan(prompt.indexOf('CATALOG RULES:'));
    // Same rules with an empty catalog and with voice replies on.
    expect(buildSystemPrompt({ ...BASE, services: [] })).toContain('NEVER say you cannot see');
    expect(buildSystemPrompt({ ...BASE, voiceReplyEnabled: true })).toContain('PHOTOS:');
  });

  it('grounds photo replies in the catalog and forbids invented services', () => {
    const prompt = buildSystemPrompt({ ...BASE, services: [] });
    expect(prompt).toContain(
      'Ground every offer strictly in the SERVICE CATALOG and the knowledge base',
    );
    expect(prompt).toContain(
      'or the catalog is empty, NEVER invent or suggest a service that is not listed',
    );
    expect(prompt).toContain(
      'explain what the business does offer (or that the team will follow up)',
    );
    expect(prompt).toContain('(The catalog is empty.');
  });

  it('wraps the Vision description in the exact marker the photo rules quote', () => {
    const note = formatPhotoNote('White text "HI 42" on a red background, blue circle.');
    expect(note).toBe(
      '[The customer sent a photo. Photo description: White text "HI 42" on a red background, blue circle.]',
    );
    expect(note.startsWith(PHOTO_NOTE_PREFIX)).toBe(true);
  });

  it('keeps the Vision prompt inside the catalog and quoting visible text', () => {
    const empty = buildVisionPrompt([], '');
    expect(empty).toContain('quote any visible text exactly');
    expect(empty).toContain('has not listed any services');
    expect(empty).toContain('do not guess or suggest any service');
    expect(empty).not.toContain('most likely want');
    expect(empty).not.toContain('The customer wrote');

    const listed = buildVisionPrompt(['Teeth cleaning', 'Whitening'], 'How much for this?');
    expect(listed).toContain('The business offers only: Teeth cleaning; Whitening.');
    expect(listed).toContain('otherwise say it matches none of them');
    expect(listed).toContain('Never suggest any other service.');
    expect(listed).toContain('The customer wrote: "How much for this?".');
    expect(listed).not.toContain('has not listed any services');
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

describe('buildSystemPrompt — date map & Armenian translit dates', () => {
  const WITH_MAP: BookingChatContext = {
    ...BOOKING,
    today: '2026-12-21',
    nowLocal: 'Monday, 2026-12-21 17:05',
    dateMap: buildLocalDateMap(new Date('2026-12-21T13:05:00Z'), 'Asia/Yerevan'),
  };

  it('renders the 7-day date map right below Now:', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: WITH_MAP });
    const now = prompt.indexOf('- Now: Monday, 2026-12-21 17:05 (Asia/Yerevan)');
    const map = prompt.indexOf('- DATE MAP');
    expect(now).toBeGreaterThan(-1);
    expect(map).toBeGreaterThan(now);
    expect(prompt).toContain('  Today: Monday 2026-12-21');
    expect(prompt).toContain('  Tomorrow: Tuesday 2026-12-22');
    expect(prompt).toContain('  In 6 days: Sunday 2026-12-27');
  });

  it('maps translit relative dates and weekdays, and asks to name the resolved date', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: WITH_MAP });
    expect(prompt).toContain('ARMENIAN TRANSLIT DATES');
    expect(prompt).toContain('aysor/aysorva/esor = այսօր (today)');
    expect(prompt).toContain('vaxy/vaxe/vaghy/vaghe/vaxva/vaghva = վաղը (tomorrow)');
    expect(prompt).toContain('myus or/myusor/musor/mysor = մյուս օրը (day after tomorrow)');
    expect(prompt).toContain('erek/yerek = երեկ (yesterday, past)');
    for (const day of [
      'erkushabti/yerkushabti = Monday',
      'ereqshabti/yereqshabti = Tuesday',
      'choreqshabti = Wednesday',
      'hingshabti = Thursday',
      'urbat = Friday',
      'shabat = Saturday',
      'kiraki = Sunday',
    ]) {
      expect(prompt).toContain(day);
    }
    expect(prompt).toContain('exact YYYY-MM-DD row in the DATE MAP');
    // Proper Armenian wording, never phonetic non-words, always the explicit date.
    expect(prompt).toContain('«այսօր», «վաղը», «մյուս օրը», «երեկ»');
    expect(prompt).toContain(
      'NEVER phonetically transliterate Latin words into Armenian non-words (never «Վաքսի»)',
    );
    expect(prompt).toContain('must name the resolved calendar date (e.g. «դեկտեմբերի 22»)');
    // Latin keys stay pure ASCII (no look-alike Armenian letters such as "օ" in "esor").
    const glossary = prompt.split('\n').find((l) => l.includes('ARMENIAN TRANSLIT DATES')) ?? '';
    const latinKeys = glossary
      .replace('- ARMENIAN TRANSLIT DATES: ', '')
      .split('; ')
      .map((entry) => entry.split(' = ')[0] ?? '');
    expect(latinKeys).toHaveLength(11);
    for (const key of latinKeys) expect(key).toMatch(/^[a-z /]+$/);
  });

  it('refuses past dates explicitly instead of silently moving them', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: WITH_MAP });
    expect(prompt).toContain('- PAST DATES:');
    expect(prompt).toMatch(/erek\/yerek, yesterday, or an earlier hour today/);
    expect(prompt).toContain('say clearly that this time is in the past and cannot be booked');
    expect(prompt).toContain('offer 2 upcoming slots with their explicit dates');
    expect(prompt).toContain('Never silently move the request to another day.');
  });

  it('keeps the glossary in lead-capture mode without tool or availability claims', () => {
    const prompt = buildSystemPrompt({
      ...BASE,
      booking: WITH_MAP,
      humanHandoffAvailable: true,
      calendarLeadCaptureMode: true,
    });
    expect(prompt).toContain('- DATE MAP');
    expect(prompt).toContain('ARMENIAN TRANSLIT DATES');
    expect(prompt).not.toContain('book_appointment');
    expect(prompt).not.toContain('check_availability');
  });

  it('emits the glossary on every booking turn, whatever the latest message language', () => {
    for (const lang of ['en', 'ru', 'hy', 'auto'] as const) {
      const prompt = buildSystemPrompt({
        ...BASE,
        latestMessageLanguage: lang,
        booking: WITH_MAP,
      });
      expect(prompt).toContain('ARMENIAN TRANSLIT DATES');
    }
  });

  it('omits the date map (but keeps the glossary) when no map is provided', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).not.toContain('- DATE MAP');
    expect(prompt).toContain('ARMENIAN TRANSLIT DATES');
  });

  it('requires a full-date comparison before calling a booking same-day or a duplicate', () => {
    const prompt = buildSystemPrompt({
      ...BASE,
      booking: {
        ...WITH_MAP,
        upcomingBookings: [
          {
            id: '00000000-0000-4000-8000-0000000000f2',
            serviceName: 'Haircut',
            resourceName: 'Default',
            localDate: '2026-12-23',
            localTime: '15:00',
            localEndDate: '2026-12-23',
            localEndTime: '15:40',
            bookingMode: 'HOURLY',
          },
        ],
      },
    });
    expect(prompt).toMatch(
      /UPCOMING BOOKINGS:\n- Compare the FULL YYYY-MM-DD date \(never only HH:MM\) before treating an upcoming booking as same-day or a duplicate\.\n- id 00000000-0000-4000-8000-0000000000f2: Haircut with Default, 2026-12-23 15:00–15:40/,
    );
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
