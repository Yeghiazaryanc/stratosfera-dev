import { z } from 'zod';

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const TimeOfDaySchema = z.string().regex(TIME_RE, { error: 'Use HH:mm (24h)' });

export const DayHoursSchema = z
  .object({
    enabled: z.boolean(),
    open: TimeOfDaySchema,
    close: TimeOfDaySchema,
  })
  .refine((d) => !d.enabled || toMinutes(d.close) > toMinutes(d.open), {
    error: 'Closing time must be after opening time',
    path: ['close'],
  });
export type DayHours = z.infer<typeof DayHoursSchema>;

const CLOSED_DAY: DayHours = { enabled: false, open: '09:00', close: '18:00' };

/**
 * Weekly schedule. Days that are missing from stored JSON (e.g. the `{}` DB
 * default) are treated as closed.
 */
export const BusinessHoursSchema = z.object({
  mon: DayHoursSchema.default(CLOSED_DAY),
  tue: DayHoursSchema.default(CLOSED_DAY),
  wed: DayHoursSchema.default(CLOSED_DAY),
  thu: DayHoursSchema.default(CLOSED_DAY),
  fri: DayHoursSchema.default(CLOSED_DAY),
  sat: DayHoursSchema.default(CLOSED_DAY),
  sun: DayHoursSchema.default(CLOSED_DAY),
});
export type BusinessHours = z.infer<typeof BusinessHoursSchema>;

const WEEKDAY_OPEN: DayHours = { enabled: true, open: '09:00', close: '18:00' };

/** Default schedule for newly registered workspaces: Mon–Fri 09:00–18:00. */
export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  mon: WEEKDAY_OPEN,
  tue: WEEKDAY_OPEN,
  wed: WEEKDAY_OPEN,
  thu: WEEKDAY_OPEN,
  fri: WEEKDAY_OPEN,
  sat: CLOSED_DAY,
  sun: CLOSED_DAY,
};

/** Minutes since midnight of a validated `HH:mm` string. */
export function toMinutes(hhmm: string): number {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number.parseInt(h, 10) * 60 + Number.parseInt(m, 10);
}

const SHORT_WEEKDAY_TO_KEY: Readonly<Record<string, Weekday>> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timezone);
  if (fmt === undefined) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timezone, fmt);
  }
  return fmt;
}

export interface ZonedWeekTime {
  weekday: Weekday;
  minutes: number;
}

/** Wall-clock weekday + minutes-since-midnight of `date` in an IANA timezone. */
export function toZonedWeekTime(date: Date, timezone: string): ZonedWeekTime {
  const parts = formatterFor(timezone).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const weekday = SHORT_WEEKDAY_TO_KEY[get('weekday')];
  if (weekday === undefined) {
    throw new RangeError(`Unable to resolve weekday for timezone ${timezone}`);
  }
  const hour = Number.parseInt(get('hour'), 10);
  const minute = Number.parseInt(get('minute'), 10);
  return { weekday, minutes: hour * 60 + minute };
}

/** Schedule modifiers shared by the working-hours helpers. */
export interface ScheduleOptions {
  /** 24/7 businesses (hotels, round-the-clock services) are always open. */
  is24x7?: boolean;
}

/**
 * True when `date` falls outside the tenant's working hours in `timezone`.
 * Opening time is inclusive, closing time exclusive: `[open, close)`.
 * Always `false` in 24/7 mode.
 */
export function isAfterHours(
  date: Date,
  timezone: string,
  businessHours: BusinessHours,
  options: ScheduleOptions = {},
): boolean {
  if (options.is24x7 === true) return false;
  const { weekday, minutes } = toZonedWeekTime(date, timezone);
  const day = businessHours[weekday];
  if (!day.enabled) return true;
  return minutes < toMinutes(day.open) || minutes >= toMinutes(day.close);
}

/** Parses stored JSON (possibly `{}`) into a full schedule; invalid data is rejected. */
export function parseBusinessHours(value: unknown): BusinessHours {
  return BusinessHoursSchema.parse(value ?? {});
}

/** `Area/Location[/Sub]`, `UTC` or `Etc/…` names — rejects raw offsets such as `+04:00`. */
const IANA_NAME_RE = /^(?:UTC|[A-Za-z][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_+-]+){1,2})$/;

/**
 * True for a real IANA timezone name known to the runtime's Intl database.
 * Offset strings (`+04:00`), which newer engines also accept, are rejected so
 * that only DST-aware zone names ever reach the engine or Google Calendar.
 */
export function isIanaTimezone(tz: string): boolean {
  if (tz.length === 0 || tz.length > 64 || !IANA_NAME_RE.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch (err: unknown) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

/** Throws a `RangeError` unless `tz` is a valid IANA timezone name. */
export function assertIanaTimezone(tz: string): void {
  if (!isIanaTimezone(tz)) throw new RangeError('Invalid IANA timezone');
}

/** Validates an IANA timezone name using the runtime's Intl database. */
export const TimezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isIanaTimezone, { error: 'Unknown IANA timezone' });
