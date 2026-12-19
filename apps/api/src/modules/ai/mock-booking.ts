import {
  type LanguageCode,
  addLocalDays,
  formatMinorCurrency,
  isSupportedCurrency,
  parseLocalDate,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { z } from 'zod';
import type {
  BookingChatContext,
  CatalogService,
  LlmTenantContext,
  LlmToolResult,
  LlmToolset,
} from './llm-provider';
import { type NormalizedText, matchServices, matchesKeyword, normalize } from './mock-nlu';

/**
 * Deterministic booking agent for the offline MockLlmProvider. It parses
 * HY / HY-translit / RU / EN booking, reschedule and cancel requests, calls the
 * real booking tools (same toolset the OpenAI loop uses) and replies in the
 * customer's language.
 */

export type BookingIntent = 'book' | 'reschedule' | 'cancel';

const INTENT_KEYWORDS: Readonly<Record<BookingIntent, readonly string[]>> = {
  cancel: ['cancel', 'chegharkel', 'cheghark', 'chexark', 'otmen', 'отмен', 'չեղարկ'],
  reschedule: [
    'reschedule',
    'move my',
    'teghapox',
    'texapox',
    'perenes',
    'перенес',
    'перенос',
    'տեղափոխ',
  ],
  book: [
    'grancvel',
    'grancvem',
    'granc',
    'book',
    'appointment',
    'reserve',
    'reservation',
    'запис',
    'бронир',
    'забронир',
    'գրանց',
    'ամրագր',
  ],
};

/** Cancel / reschedule win over book ("cancel my booking" also contains "book"). */
export function detectBookingIntent(raw: string): BookingIntent | null {
  const input = normalize(raw);
  for (const intent of ['cancel', 'reschedule', 'book'] as const) {
    if (INTENT_KEYWORDS[intent].some((k) => matchesKeyword(input, k))) return intent;
  }
  return null;
}

const TODAY_WORDS = ['today', 'aysor', 'сегодня', 'այսօր'];
const TOMORROW_WORDS = ['tomorrow', 'vaxy', 'vakhy', 'vaghy', 'vax', 'завтра', 'վաղը', 'վաղ'];
const DAY_AFTER_WORDS = ['послезавтра', 'day after tomorrow'];

function hasWord(input: NormalizedText, words: readonly string[]): boolean {
  return words.some((w) =>
    w.includes(' ') ? input.text.includes(w) : input.tokens.some((t) => t === w),
  );
}

/** ISO dates mentioned in the message (YYYY-MM-DD), in order. */
export function parseIsoDates(raw: string): string[] {
  return [...raw.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)]
    .map((m) => m[1] ?? '')
    .filter((d) => parseLocalDate(d) !== null);
}

/** Local date the customer refers to, relative to `today` (tenant timezone). */
export function parseDate(raw: string, today: string): string | null {
  const iso = parseIsoDates(raw)[0];
  if (iso !== undefined) return iso;
  const input = normalize(raw);
  if (hasWord(input, DAY_AFTER_WORDS)) return addLocalDays(today, 2);
  if (hasWord(input, TOMORROW_WORDS)) return addLocalDays(today, 1);
  if (hasWord(input, TODAY_WORDS)) return today;
  return null;
}

/** `HH:mm` from "15:00", "9.30" or "19:00". */
export function parseTime(raw: string): string | null {
  const match = /(?:^|[^\d])([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d)/.exec(raw);
  if (match === null) return null;
  return `${(match[1] ?? '').padStart(2, '0')}:${match[2] ?? '00'}`;
}

const NAME_PATTERNS: readonly RegExp[] = [
  /\banuns\s+(\p{L}{2,})/iu,
  /\bim anuny\s+(\p{L}{2,})/iu,
  /\bmy name is\s+(\p{L}{2,})/iu,
  /\bname\s*[:-]\s*(\p{L}{2,})/iu,
  /меня зовут\s+(\p{L}{2,})/iu,
  /(?:անունս|իմ անունը)\s+(\p{L}{2,})/u,
];

export function parseName(raw: string): string | null {
  for (const re of NAME_PATTERNS) {
    const name = re.exec(raw)?.[1];
    if (name !== undefined) {
      const chars = Array.from(name);
      return `${(chars[0] ?? '').toLocaleUpperCase()}${chars.slice(1).join('').toLocaleLowerCase()}`;
    }
  }
  return null;
}

export function parsePartySize(raw: string): number | null {
  const lower = raw.toLowerCase();
  const patterns = [
    /\b(?:for|party of)\s+(\d{1,3})\b/u,
    /(?:^|\s)на\s+(\d{1,3})(?!\d)/u,
    /(\d{1,3})\s*(?:hogi|hogu|hogov|человек|чел|persons|people|guests|pax|հոգի|հոգու|անձ)/u,
  ];
  for (const re of patterns) {
    const n = re.exec(lower)?.[1];
    if (n !== undefined) {
      const value = Number.parseInt(n, 10);
      if (value >= 1 && value <= 1000) return value;
    }
  }
  return null;
}

export function parsePhone(raw: string): string | null {
  const match = /(\+?\d[\d\s()-]{6,}\d)/.exec(raw);
  if (match?.[1] === undefined) return null;
  const digits = match[1].replace(/[\s()-]/g, '');
  return /^\+?\d{7,15}$/.test(digits) ? digits : null;
}

// ---------------------------------------------------------------------------
// Phrases
// ---------------------------------------------------------------------------

interface BookingPhrases {
  booked(service: string, date: string, time: string, resource: string): string;
  stayBooked(service: string, from: string, to: string, nights: number, resource: string): string;
  total(amount: string): string;
  address(value: string): string;
  map(url: string): string;
  slotTaken: string;
  freeSlots(date: string, list: string): string;
  noSlots(date: string): string;
  askName: string;
  askService(list: string): string;
  askDateTime: string;
  askNewTime: string;
  rescheduled(date: string, time: string, resource: string): string;
  cancelled(service: string, date: string, time: string): string;
  noBookings: string;
  failed: string;
}

const PHRASES: Readonly<Record<LanguageCode, BookingPhrases>> = {
  hy: {
    booked: (s, d, t, r) => `✅ Ձեր գրանցումը հաստատված է՝ ${s}, ${d}, ժամը ${t} (${r})։`,
    stayBooked: (s, f, to, n, r) =>
      `✅ Ձեր ամրագրումը հաստատված է՝ ${s}, ${f} → ${to}, ${String(n)} գիշեր (${r})։`,
    total: (a) => `Ընդհանուր արժեքը՝ ${a}։`,
    address: (v) => `📍 Հասցե՝ ${v}`,
    map: (u) => `🗺 Քարտեզ՝ ${u}`,
    slotTaken: 'Ցավոք, այդ ժամը արդեն զբաղված է։',
    freeSlots: (d, l) => `${d}-ին ազատ ժամեր՝ ${l}։ Ո՞ր ժամն է Ձեզ հարմար։`,
    noSlots: (d) => `${d}-ին ազատ ժամեր չկան։ Խնդրում եմ ընտրեք այլ օր։`,
    askName: 'Խնդրում եմ նշեք Ձեր անունը, և ես անմիջապես կամրագրեմ։',
    askService: (l) => `Ո՞ր ծառայության համար եք ցանկանում գրանցվել՝\n${l}`,
    askDateTime: 'Խնդրում եմ գրեք ցանկալի օրը և ժամը (օրինակ՝ վաղը 15:00)։',
    askNewTime: 'Ո՞ր օրվա և ժամի վրա տեղափոխեմ Ձեր գրանցումը։',
    rescheduled: (d, t, r) => `✅ Ձեր գրանցումը տեղափոխված է՝ ${d}, ժամը ${t} (${r})։`,
    cancelled: (s, d, t) => `Ձեր գրանցումը (${s}, ${d}, ${t}) չեղարկված է։ Սպասում ենք Ձեզ կրկին։`,
    noBookings: 'Ձեր անունով ակտիվ գրանցում չգտա։',
    failed: 'Չհաջողվեց կատարել գործողությունը։ Մեր ադմինիստրատորը շուտով կկապվի Ձեզ հետ։',
  },
  ru: {
    booked: (s, d, t, r) => `✅ Ваша запись подтверждена: ${s}, ${d} в ${t} (${r}).`,
    stayBooked: (s, f, to, n, r) =>
      `✅ Бронирование подтверждено: ${s}, ${f} → ${to}, ночей: ${String(n)} (${r}).`,
    total: (a) => `Итого: ${a}.`,
    address: (v) => `📍 Адрес: ${v}`,
    map: (u) => `🗺 Карта: ${u}`,
    slotTaken: 'К сожалению, это время уже занято.',
    freeSlots: (d, l) => `Свободное время на ${d}: ${l}. Какое время вам удобно?`,
    noSlots: (d) => `На ${d} свободного времени нет. Пожалуйста, выберите другой день.`,
    askName: 'Подскажите, пожалуйста, ваше имя — и я сразу оформлю запись.',
    askService: (l) => `На какую услугу вас записать?\n${l}`,
    askDateTime: 'Напишите, пожалуйста, желаемый день и время (например: завтра 15:00).',
    askNewTime: 'На какой день и время перенести вашу запись?',
    rescheduled: (d, t, r) => `✅ Ваша запись перенесена: ${d} в ${t} (${r}).`,
    cancelled: (s, d, t) => `Ваша запись (${s}, ${d}, ${t}) отменена. Будем рады видеть вас снова!`,
    noBookings: 'Я не нашла у вас активных записей.',
    failed: 'Не удалось выполнить действие. Наш администратор скоро свяжется с вами.',
  },
  en: {
    booked: (s, d, t, r) => `✅ You're booked: ${s} on ${d} at ${t} (${r}).`,
    stayBooked: (s, f, to, n, r) =>
      `✅ Your stay is confirmed: ${s}, ${f} → ${to}, ${String(n)} night(s) (${r}).`,
    total: (a) => `Total: ${a}.`,
    address: (v) => `📍 Address: ${v}`,
    map: (u) => `🗺 Map: ${u}`,
    slotTaken: 'Sorry, that time is already taken.',
    freeSlots: (d, l) => `Free times on ${d}: ${l}. Which works for you?`,
    noSlots: (d) => `There are no free times on ${d}. Please choose another day.`,
    askName: "Could you tell me your name? Then I'll book it right away.",
    askService: (l) => `Which service would you like to book?\n${l}`,
    askDateTime: 'Please tell me the day and time you prefer (e.g. tomorrow 15:00).',
    askNewTime: 'Which day and time should I move your booking to?',
    rescheduled: (d, t, r) => `✅ Your booking was moved to ${d} at ${t} (${r}).`,
    cancelled: (s, d, t) =>
      `Your booking (${s}, ${d}, ${t}) has been cancelled. Hope to see you again!`,
    noBookings: "I couldn't find an upcoming booking for you.",
    failed: "I couldn't complete that. Our administrator will contact you shortly.",
  },
};

/** `2026-12-15` → `15.12.2026`. */
function displayDate(date: string): string {
  const [y = '', m = '', d = ''] = date.split('-');
  return `${d}.${m}.${y}`;
}

const ConfirmationSchema = z.object({
  bookingId: z.string(),
  serviceName: z.string().nullable(),
  resourceName: z.string(),
  bookingMode: z.string(),
  localDate: z.string(),
  localTime: z.string(),
  localEndDate: z.string(),
  estimatedValueMinor: z.number(),
  currency: z.string(),
  businessAddress: z.string().nullable(),
  googleMapsUrl: z.string().nullable(),
});

const SlotsSchema = z.object({
  closed: z.boolean(),
  slots: z.array(z.object({ localTime: z.string() })),
});

const CancelledSchema = z.object({
  serviceName: z.string().nullable(),
  localDate: z.string(),
  localTime: z.string(),
});

export interface MockBookingTurn {
  text: string;
  toolRounds: number;
}

/**
 * Runs the booking dialogue for one message. Returns null when the message is
 * not a booking request (the regular mock reply handles it).
 */
export async function runMockBookingTurn(
  userMessage: string,
  context: LlmTenantContext,
  booking: BookingChatContext,
  tools: LlmToolset,
  lang: LanguageCode,
): Promise<MockBookingTurn | null> {
  // Safe Lead-Capture Mode exposes no availability / booking tools: plain reply.
  if (!tools.definitions.some((d) => d.name === 'check_availability')) return null;
  const intent = detectBookingIntent(userMessage);
  if (intent === null) return null;
  const p = PHRASES[lang];
  let rounds = 0;
  const call = async (name: string, args: Record<string, unknown>): Promise<LlmToolResult> => {
    rounds += 1;
    return tools.execute(name, args);
  };
  const done = (text: string): MockBookingTurn => ({ text, toolRounds: rounds });

  function confirmationLines(result: LlmToolResult, kind: 'booked' | 'rescheduled'): string {
    if (!result.ok) return p.failed;
    const c = ConfirmationSchema.parse(result.data);
    const service = c.serviceName ?? '';
    const lines =
      kind === 'rescheduled'
        ? [p.rescheduled(displayDate(c.localDate), c.localTime, c.resourceName)]
        : c.bookingMode === 'MULTI_DAY'
          ? [
              p.stayBooked(
                service,
                displayDate(c.localDate),
                displayDate(c.localEndDate),
                Math.max(
                  1,
                  Math.round((Date.parse(c.localEndDate) - Date.parse(c.localDate)) / 86_400_000),
                ),
                c.resourceName,
              ),
            ]
          : [p.booked(service, displayDate(c.localDate), c.localTime, c.resourceName)];
    if (kind === 'booked' && c.bookingMode === 'MULTI_DAY' && isSupportedCurrency(c.currency)) {
      lines.push(p.total(formatMinorCurrency(c.estimatedValueMinor, c.currency)));
    }
    if (c.businessAddress !== null) lines.push(p.address(c.businessAddress));
    if (c.googleMapsUrl !== null) lines.push(p.map(c.googleMapsUrl));
    return lines.join('\n');
  }

  async function suggestSlots(
    serviceId: string,
    date: string,
    partySize: number | null,
  ): Promise<string> {
    const result = await call('check_availability', {
      serviceId,
      date,
      ...(partySize !== null && { partySize }),
    });
    if (!result.ok) return p.failed;
    const slots = SlotsSchema.parse(result.data);
    if (slots.closed || slots.slots.length === 0) return p.noSlots(displayDate(date));
    return p.freeSlots(
      displayDate(date),
      slots.slots
        .slice(0, 6)
        .map((s) => s.localTime)
        .join(', '),
    );
  }

  const time = parseTime(userMessage);
  const date = parseDate(userMessage, booking.today);

  if (intent === 'cancel' || intent === 'reschedule') {
    const target = booking.upcomingBookings[0];
    if (target === undefined) return done(p.noBookings);
    if (intent === 'cancel') {
      const result = await call('cancel_appointment', { bookingId: target.id });
      if (!result.ok) return done(p.failed);
      const c = CancelledSchema.parse(result.data);
      return done(p.cancelled(c.serviceName ?? '', displayDate(c.localDate), c.localTime));
    }
    if (target.bookingMode === 'MULTI_DAY') {
      const [checkIn, checkOut] = parseIsoDates(userMessage);
      if (checkIn === undefined || checkOut === undefined) return done(p.askNewTime);
      const result = await call('reschedule_appointment', {
        bookingId: target.id,
        newStartAt: checkIn,
        newCheckOutDate: checkOut,
      });
      return done(result.ok ? confirmationLines(result, 'rescheduled') : p.slotTaken);
    }
    if (time === null) return done(p.askNewTime);
    const targetDate = date ?? toLocalDate(new Date(target.startAt), context.timezone);
    const newStartAt = zonedDateTimeToUtc(targetDate, time, context.timezone).toISOString();
    const result = await call('reschedule_appointment', { bookingId: target.id, newStartAt });
    if (result.ok) return done(confirmationLines(result, 'rescheduled'));
    if (result.code === 'SLOT_UNAVAILABLE' && target.serviceName !== null) {
      const service = context.services.find((s) => s.name === target.serviceName);
      if (service !== undefined) {
        return done(`${p.slotTaken}\n${await suggestSlots(service.id, targetDate, null)}`);
      }
    }
    return done(result.code === 'SLOT_UNAVAILABLE' ? p.slotTaken : p.failed);
  }

  // ---- book ----
  const service = pickService(userMessage, context.services, booking);
  if (service === null) {
    return done(p.askService(context.services.map((s) => `• ${s.name}`).join('\n')));
  }
  const partySize = parsePartySize(userMessage);
  const name = parseName(userMessage) ?? booking.customerName;
  const phone = parsePhone(userMessage);

  if (booking.bookingMode === 'MULTI_DAY') {
    const [checkIn, checkOut] = parseIsoDates(userMessage);
    if (checkIn === undefined || checkOut === undefined) return done(p.askDateTime);
    if (name === null) return done(p.askName);
    const result = await call('book_appointment', {
      serviceId: service.id,
      checkInDate: checkIn,
      checkOutDate: checkOut,
      customerName: name,
      ...(phone !== null && { customerPhone: phone }),
    });
    return done(result.ok ? confirmationLines(result, 'booked') : p.slotTaken);
  }

  if (date === null) return done(p.askDateTime);
  if (time === null) return done(await suggestSlots(service.id, date, partySize));
  if (name === null) return done(p.askName);
  const startAt = zonedDateTimeToUtc(date, time, context.timezone).toISOString();
  const result = await call('book_appointment', {
    serviceId: service.id,
    startAt,
    customerName: name,
    ...(partySize !== null && { partySize }),
    ...(phone !== null && { customerPhone: phone }),
  });
  if (result.ok) return done(confirmationLines(result, 'booked'));
  if (result.code === 'SLOT_UNAVAILABLE') {
    return done(`${p.slotTaken}\n${await suggestSlots(service.id, date, partySize)}`);
  }
  return done(p.failed);
}

/** Matched service; the only / first service for single-catalog or table / stay tenants. */
function pickService(
  userMessage: string,
  services: readonly CatalogService[],
  booking: BookingChatContext,
): CatalogService | null {
  const matched = matchServices(normalize(userMessage), services);
  if (matched[0] !== undefined) return matched[0];
  if (services.length === 1 || booking.bookingMode !== 'HOURLY') return services[0] ?? null;
  return null;
}
