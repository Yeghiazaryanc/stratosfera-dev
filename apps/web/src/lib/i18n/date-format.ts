import type { ActiveLocale } from './config';

/**
 * Single, locale-safe date/time formatting entry point for the UI.
 *
 * - `en` uses `Intl` with an explicit `en-US` tag (shipped by every engine), so
 *   output never depends on the OS / browser locale.
 * - `hy` never asks `Intl` for Armenian text: browsers without Armenian ICU data
 *   silently fall back to the runtime locale (e.g. "19 дек. 2026 г."). Instead we
 *   read numeric parts via `en-US` and build the string from fixed tables, so
 *   Node (SSR) and every browser produce identical output.
 *
 * Pass `timeZone` (IANA) whenever the value must match across server and client
 * (e.g. business-timezone booking times). Without it the viewer's zone is used.
 */

export interface DateFormatOptions {
  timeZone?: string;
}

export interface TimeFormatOptions extends DateFormatOptions {
  /** Force 24h output for `en` too (Armenian is always 24h). */
  hourCycle?: 'h23';
}

const HY_MONTHS_SHORT = [
  'հնվ',
  'փտր',
  'մրտ',
  'ապր',
  'մյս',
  'հնս',
  'հլս',
  'օգս',
  'սպտ',
  'հկտ',
  'նյմ',
  'դկտ',
] as const;

/** Indexed like `Date#getDay()` (0 = Sunday). */
const HY_WEEKDAYS_SHORT = ['Կիր', 'Երկ', 'Երք', 'Չրք', 'Հնգ', 'Ուրբ', 'Շբթ'] as const;

const EN_WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface DateParts {
  year: string;
  /** 1–12 */
  month: number;
  day: string;
  /** Always two digits, 00–23. */
  hour: string;
  minute: string;
  /** 0 = Sunday */
  weekday: number;
}

function toDate(value: string | Date): Date | null {
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

function zoned(opts: DateFormatOptions): { timeZone?: string } {
  return opts.timeZone === undefined ? {} : { timeZone: opts.timeZone };
}

/** Numeric calendar parts in `timeZone`, read through the always-available `en-US` data. */
function partsOf(date: Date, opts: DateFormatOptions): DateParts | null {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
    ...zoned(opts),
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const month = Number.parseInt(get('month'), 10);
  const weekday = EN_WEEKDAY_INDEX[get('weekday')];
  const hour = get('hour');
  if (!Number.isInteger(month) || weekday === undefined || hour === '') return null;
  return {
    year: get('year'),
    month,
    day: String(Number.parseInt(get('day'), 10)),
    // Some engines emit "24" for midnight even with h23.
    hour: hour === '24' ? '00' : hour.padStart(2, '0'),
    minute: get('minute').padStart(2, '0'),
    weekday,
  };
}

function hyMonth(p: DateParts): string {
  return HY_MONTHS_SHORT[p.month - 1] ?? String(p.month);
}

function hyWeekday(p: DateParts): string {
  return HY_WEEKDAYS_SHORT[p.weekday] ?? '';
}

function en(date: Date, options: Intl.DateTimeFormatOptions, opts: DateFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { ...options, ...zoned(opts) }).format(date);
}

/** Runs `build` on a valid date, or returns `''` for invalid input (never throws). */
function safely(value: string | Date, build: (date: Date) => string): string {
  const date = toDate(value);
  return date === null ? '' : build(date);
}

function hyParts(date: Date, opts: DateFormatOptions, build: (p: DateParts) => string): string {
  const p = partsOf(date, opts);
  return p === null ? '' : build(p);
}

/** `Dec 19, 2026` / `19 դկտ 2026` */
export function formatDate(
  locale: ActiveLocale,
  value: string | Date,
  opts: DateFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(date, opts, (p) => `${p.day} ${hyMonth(p)} ${p.year}`)
      : en(date, { dateStyle: 'medium' }, opts),
  );
}

/** `Dec 19, 2026, 2:00 PM` / `19 դկտ 2026, 14:00` */
export function formatDateTime(
  locale: ActiveLocale,
  value: string | Date,
  opts: DateFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(date, opts, (p) => `${p.day} ${hyMonth(p)} ${p.year}, ${p.hour}:${p.minute}`)
      : en(date, { dateStyle: 'medium', timeStyle: 'short' }, opts),
  );
}

/** `02:00 PM` (or `14:00` with `hourCycle: 'h23'`) / `14:00` */
export function formatTime(
  locale: ActiveLocale,
  value: string | Date,
  opts: TimeFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(date, opts, (p) => `${p.hour}:${p.minute}`)
      : en(
          date,
          {
            hour: '2-digit',
            minute: '2-digit',
            ...(opts.hourCycle !== undefined && { hourCycle: opts.hourCycle }),
          },
          opts,
        ),
  );
}

/** `Dec 19` / `19 դկտ` */
export function formatDayMonth(
  locale: ActiveLocale,
  value: string | Date,
  opts: DateFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(date, opts, (p) => `${p.day} ${hyMonth(p)}`)
      : en(date, { day: 'numeric', month: 'short' }, opts),
  );
}

/** `Sat, Dec 19` / `Շբթ, 19 դկտ` */
export function formatWeekdayDayMonth(
  locale: ActiveLocale,
  value: string | Date,
  opts: DateFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(date, opts, (p) => `${hyWeekday(p)}, ${p.day} ${hyMonth(p)}`)
      : en(date, { weekday: 'short', day: 'numeric', month: 'short' }, opts),
  );
}

/** `12/19/26` / `19.12.2026` */
export function formatShortDate(
  locale: ActiveLocale,
  value: string | Date,
  opts: DateFormatOptions = {},
): string {
  return safely(value, (date) =>
    locale === 'hy'
      ? hyParts(
          date,
          opts,
          (p) => `${p.day.padStart(2, '0')}.${String(p.month).padStart(2, '0')}.${p.year}`,
        )
      : en(date, { dateStyle: 'short' }, opts),
  );
}
