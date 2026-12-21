/**
 * Pure, timezone-safe availability engine for the 3 booking modes
 * (HOURLY / TABLE / MULTI_DAY). No I/O, no date libraries — only `Intl` with
 * the tenant's IANA timezone, so it runs identically in the API, the web app
 * and unit tests.
 */
import {
  type BusinessHours,
  type ScheduleOptions,
  type Weekday,
  toMinutes,
} from './business-hours';

export interface TimeInterval {
  start: Date;
  end: Date;
}

export interface AvailabilityResource {
  id: string;
  name: string;
  capacity: number;
  kind: 'SPECIALIST' | 'TABLE' | 'ROOM' | 'COURT';
}

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export const DEFAULT_SLOT_STEP_MINUTES = 30;
export const DEFAULT_MIN_LEAD_MINUTES = 30;
export const MAX_STAY_NIGHTS = 60;

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
}

/** Parses a strict calendar date (`YYYY-MM-DD`, rejecting e.g. `2026-02-30`). */
export function parseLocalDate(value: string): LocalDateParts | null {
  const match = LOCAL_DATE_RE.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function requireLocalDate(value: string): LocalDateParts {
  const parts = parseLocalDate(value);
  if (parts === null) throw new RangeError(`Invalid local date: ${value}`);
  return parts;
}

function formatLocalDate({ year, month, day }: LocalDateParts): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Adds whole calendar days to a `YYYY-MM-DD` date. */
export function addLocalDays(date: string, days: number): string {
  const { year, month, day } = requireLocalDate(date);
  const shifted = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return formatLocalDate({
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  });
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function localDaysBetween(from: string, to: string): number {
  const a = requireLocalDate(from);
  const b = requireLocalDate(to);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS,
  );
}

const JS_DAY_TO_WEEKDAY: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Weekday key of a calendar date (independent of any timezone). */
export function weekdayOfLocalDate(date: string): Weekday {
  const { year, month, day } = requireLocalDate(date);
  const weekday = JS_DAY_TO_WEEKDAY[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  if (weekday === undefined) throw new RangeError(`Unable to resolve weekday for ${date}`);
  return weekday;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = partsFormatterCache.get(timezone);
  if (fmt === undefined) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    partsFormatterCache.set(timezone, fmt);
  }
  return fmt;
}

interface ZonedParts extends LocalDateParts {
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(instant: Date, timezone: string): ZonedParts {
  const parts = partsFormatter(timezone).formatToParts(instant);
  const num = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value;
    if (raw === undefined) throw new RangeError(`Missing ${type} for timezone ${timezone}`);
    return Number.parseInt(raw, 10);
  };
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: num('hour'),
    minute: num('minute'),
    second: num('second'),
  };
}

/** Offset (ms) of `timezone` from UTC at `instant` (e.g. +4h for Asia/Yerevan). */
function timezoneOffsetMs(instant: Date, timezone: string): number {
  const p = zonedParts(instant, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Local calendar date (`YYYY-MM-DD`) of `instant` in `timezone`. */
export function toLocalDate(instant: Date, timezone: string): string {
  return formatLocalDate(zonedParts(instant, timezone));
}

/** Local wall-clock time (`HH:mm`) of `instant` in `timezone`. */
export function toLocalTime(instant: Date, timezone: string): string {
  const p = zonedParts(instant, timezone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * Converts a wall-clock `date` + `time` (`HH:mm`) in `timezone` to a UTC
 * instant. Two-pass offset resolution keeps it correct across DST changes
 * (a non-existent spring-forward time resolves to the post-transition offset).
 */
export function zonedDateTimeToUtc(date: string, time: string, timezone: string): Date {
  const { year, month, day } = requireLocalDate(date);
  const minutes = toMinutes(time);
  const wallClockAsUtc = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  const firstOffset = timezoneOffsetMs(new Date(wallClockAsUtc), timezone);
  const candidate = wallClockAsUtc - firstOffset;
  const secondOffset = timezoneOffsetMs(new Date(candidate), timezone);
  return new Date(secondOffset === firstOffset ? candidate : wallClockAsUtc - secondOffset);
}

export type LocalDateTimeResolution =
  | { ok: true; instant: Date }
  | { ok: false; reason: 'INVALID_LOCAL_DATE_TIME' | 'NONEXISTENT_LOCAL_TIME' };

const STRICT_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Strict wall-clock → UTC conversion for user / AI supplied times. Unlike
 * `zonedDateTimeToUtc` (which silently shifts), it never returns an instant
 * whose local rendering differs from the input:
 * - a time skipped by a spring-forward DST change is rejected;
 * - an ambiguous fall-back time resolves to its FIRST occurrence (earliest instant).
 * Candidates come from the offsets in effect at the wall-clock instant and
 * 24 h either side, which always straddle a single transition.
 */
export function resolveLocalDateTime(
  date: string,
  time: string,
  timezone: string,
): LocalDateTimeResolution {
  const parts = parseLocalDate(date);
  if (parts === null || !STRICT_TIME_RE.test(time)) {
    return { ok: false, reason: 'INVALID_LOCAL_DATE_TIME' };
  }
  const minutes = toMinutes(time);
  const wallClockAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    Math.floor(minutes / 60),
    minutes % 60,
  );
  const offsets = new Set(
    [wallClockAsUtc - DAY_MS, wallClockAsUtc, wallClockAsUtc + DAY_MS].map((t) =>
      timezoneOffsetMs(new Date(t), timezone),
    ),
  );
  const matches = [...offsets]
    .map((offset) => wallClockAsUtc - offset)
    .filter((t) => {
      const instant = new Date(t);
      return toLocalDate(instant, timezone) === date && toLocalTime(instant, timezone) === time;
    })
    .sort((a, b) => a - b);
  const first = matches[0];
  return first === undefined
    ? { ok: false, reason: 'NONEXISTENT_LOCAL_TIME' }
    : { ok: true, instant: new Date(first) };
}

export function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
}

/**
 * True when `[start, end)` is free on a resource: no busy interval, each
 * widened by `bufferMinutes` on both sides, overlaps it.
 */
export function isIntervalFree(
  candidate: TimeInterval,
  busy: readonly TimeInterval[],
  bufferMinutes: number,
): boolean {
  const bufferMs = bufferMinutes * MINUTE_MS;
  return busy.every(
    (b) =>
      !intervalsOverlap(candidate, {
        start: new Date(b.start.getTime() - bufferMs),
        end: new Date(b.end.getTime() + bufferMs),
      }),
  );
}

/**
 * True when `[start, end)` lies inside the opening hours of the local day on
 * which it starts (opening inclusive, closing inclusive for the end instant).
 * In 24/7 mode every non-empty interval qualifies.
 */
export function isWithinBusinessHours(
  interval: TimeInterval,
  timezone: string,
  businessHours: BusinessHours,
  options: ScheduleOptions = {},
): boolean {
  if (options.is24x7 === true) return interval.end.getTime() > interval.start.getTime();
  const date = toLocalDate(interval.start, timezone);
  const day = businessHours[weekdayOfLocalDate(date)];
  if (!day.enabled) return false;
  const open = zonedDateTimeToUtc(date, day.open, timezone);
  const close = zonedDateTimeToUtc(date, day.close, timezone);
  return (
    interval.start.getTime() >= open.getTime() &&
    interval.end.getTime() <= close.getTime() &&
    interval.end.getTime() > interval.start.getTime()
  );
}

/** Resources able to host `partySize` guests, smallest fitting capacity first. */
export function eligibleResources<T extends AvailabilityResource>(
  resources: readonly T[],
  partySize: number | undefined,
): T[] {
  const needed = partySize ?? 1;
  return resources
    .filter((r) => r.capacity >= needed)
    .sort(
      (a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
}

export interface HourlySlot {
  startAt: string;
  endAt: string;
  /** Free resources for this slot, best fit (smallest capacity) first. */
  resourceIds: string[];
}

export interface HourlyAvailabilityInput {
  /** Local calendar date in the tenant timezone (`YYYY-MM-DD`). */
  date: string;
  timezone: string;
  businessHours: BusinessHours;
  durationMinutes: number;
  bufferMinutes: number;
  now: Date;
  resources: readonly AvailabilityResource[];
  /** Busy intervals keyed by resource id (DB bookings + that resource's calendar). */
  busyIntervalsByResource: ReadonlyMap<string, readonly TimeInterval[]>;
  /** TABLE mode: only resources with `capacity >= partySize` are offered. */
  partySize?: number;
  /**
   * 24/7 mode: ignores `businessHours` and offers starts across the whole
   * local day (00:00 → next 00:00); busy blocks, buffer, lead time and
   * capacity still apply.
   */
  is24x7?: boolean;
  slotStepMinutes?: number;
  minLeadMinutes?: number;
}

export interface HourlyAvailabilityResult {
  date: string;
  closed: boolean;
  slots: HourlySlot[];
}

/**
 * Slot generation for HOURLY (specialists / rooms / courts) and TABLE
 * (restaurants: `partySize` vs table capacity) modes. Excludes closed days,
 * slots that would run past closing, slots starting before
 * `now + minLeadMinutes`, and per-resource busy intervals widened by the
 * booking buffer. A busy resource never blocks another resource.
 */
export function computeHourlyAvailability(
  input: HourlyAvailabilityInput,
): HourlyAvailabilityResult {
  const step = input.slotStepMinutes ?? DEFAULT_SLOT_STEP_MINUTES;
  const lead = input.minLeadMinutes ?? DEFAULT_MIN_LEAD_MINUTES;
  if (input.durationMinutes <= 0 || step <= 0) {
    throw new RangeError('durationMinutes and slotStepMinutes must be positive');
  }
  const candidates = eligibleResources(input.resources, input.partySize);
  const earliestStart = input.now.getTime() + lead * MINUTE_MS;
  const slots: HourlySlot[] = [];

  const tryStart = (start: Date): void => {
    if (start.getTime() < earliestStart) return;
    const slot = { start, end: new Date(start.getTime() + input.durationMinutes * MINUTE_MS) };
    const resourceIds = candidates
      .filter((r) =>
        isIntervalFree(slot, input.busyIntervalsByResource.get(r.id) ?? [], input.bufferMinutes),
      )
      .map((r) => r.id);
    if (resourceIds.length > 0) {
      slots.push({ startAt: slot.start.toISOString(), endAt: slot.end.toISOString(), resourceIds });
    }
  };

  if (input.is24x7 === true) {
    // Step real instants from local midnight to the next local midnight, so a
    // 23h / 25h DST day yields exactly the hours that exist on that day.
    const dayStart = zonedDateTimeToUtc(input.date, '00:00', input.timezone).getTime();
    const dayEnd = zonedDateTimeToUtc(
      addLocalDays(input.date, 1),
      '00:00',
      input.timezone,
    ).getTime();
    for (let t = dayStart; t < dayEnd; t += step * MINUTE_MS) tryStart(new Date(t));
    return { date: input.date, closed: false, slots };
  }

  const day = input.businessHours[weekdayOfLocalDate(input.date)];
  if (!day.enabled) return { date: input.date, closed: true, slots: [] };
  const openMin = toMinutes(day.open);
  const closeMin = toMinutes(day.close);
  for (let m = openMin; m + input.durationMinutes <= closeMin; m += step) {
    const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    tryStart(zonedDateTimeToUtc(input.date, time, input.timezone));
  }
  return { date: input.date, closed: false, slots };
}

export type MultiDayRejection =
  'INVALID_DATES' | 'CHECKOUT_NOT_AFTER_CHECKIN' | 'STAY_TOO_LONG' | 'CHECKIN_IN_PAST';

export interface MultiDayAvailabilityInput {
  checkInDate: string;
  checkOutDate: string;
  checkInTime: string;
  checkOutTime: string;
  timezone: string;
  now: Date;
  resources: readonly AvailabilityResource[];
  busyIntervalsByResource: ReadonlyMap<string, readonly TimeInterval[]>;
  adultsCount?: number;
  childrenCount?: number;
  unitPriceMinor: number;
  maxNights?: number;
}

export type MultiDayAvailabilityResult =
  | {
      ok: true;
      startAt: string;
      endAt: string;
      nightsCount: number;
      totalPriceMinor: number;
      totalGuests: number;
      /** Free ROOM resources fitting all guests, smallest capacity first. */
      resourceIds: string[];
    }
  | { ok: false; reason: MultiDayRejection };

/** Number of nights between two local dates, or a rejection reason. */
export function computeStay(
  checkInDate: string,
  checkOutDate: string,
  maxNights: number = MAX_STAY_NIGHTS,
): { ok: true; nightsCount: number } | { ok: false; reason: MultiDayRejection } {
  if (parseLocalDate(checkInDate) === null || parseLocalDate(checkOutDate) === null) {
    return { ok: false, reason: 'INVALID_DATES' };
  }
  const nightsCount = localDaysBetween(checkInDate, checkOutDate);
  if (nightsCount <= 0) return { ok: false, reason: 'CHECKOUT_NOT_AFTER_CHECKIN' };
  if (nightsCount > maxNights) return { ok: false, reason: 'STAY_TOO_LONG' };
  return { ok: true, nightsCount };
}

/**
 * MULTI_DAY (hotels / resorts): the stay occupies
 * `[checkInDate @ checkInTime, checkOutDate @ checkOutTime)`, so a 12:00
 * check-out and a 14:00 check-in on the same day never collide (same-day
 * turnover). Only active ROOM resources with `capacity >= adults + children`
 * qualify. Price = `nightsCount × unitPriceMinor`.
 */
export function computeMultiDayAvailability(
  input: MultiDayAvailabilityInput,
): MultiDayAvailabilityResult {
  const stay = computeStay(input.checkInDate, input.checkOutDate, input.maxNights);
  if (!stay.ok) return stay;
  if (input.checkInDate < toLocalDate(input.now, input.timezone)) {
    return { ok: false, reason: 'CHECKIN_IN_PAST' };
  }
  const start = zonedDateTimeToUtc(input.checkInDate, input.checkInTime, input.timezone);
  const end = zonedDateTimeToUtc(input.checkOutDate, input.checkOutTime, input.timezone);
  const totalGuests = Math.max(1, (input.adultsCount ?? 1) + (input.childrenCount ?? 0));
  const rooms = eligibleResources(
    input.resources.filter((r) => r.kind === 'ROOM'),
    totalGuests,
  );
  const resourceIds = rooms
    .filter((r) => isIntervalFree({ start, end }, input.busyIntervalsByResource.get(r.id) ?? [], 0))
    .map((r) => r.id);
  return {
    ok: true,
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    nightsCount: stay.nightsCount,
    totalPriceMinor: stay.nightsCount * input.unitPriceMinor,
    totalGuests,
    resourceIds,
  };
}

const WEEKDAY_NAMES: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export interface LocalDateMapEntry {
  /** `Today`, `Tomorrow`, `In 2 days`, … */
  label: string;
  weekday: string;
  /** `YYYY-MM-DD` in the tenant timezone. */
  date: string;
}

/**
 * Precomputed relative-date table for the AI prompt (small models miscount
 * weekdays): `days` entries starting at today's local date in `timezone`.
 */
export function buildLocalDateMap(now: Date, timezone: string, days = 7): LocalDateMapEntry[] {
  const today = toLocalDate(now, timezone);
  return Array.from({ length: days }, (_, i) => {
    const date = addLocalDays(today, i);
    return {
      label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : `In ${String(i)} days`,
      weekday: WEEKDAY_NAMES[weekdayOfLocalDate(date)],
      date,
    };
  });
}
