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
  /** Guests per unit (table seats / room occupancy). */
  capacity: number;
  kind: 'SPECIALIST' | 'TABLE' | 'ROOM' | 'COURT';
  /** Parallel identical units (default 1). */
  unitCapacity?: number;
  /** Normalized category key (`categoryKey()`), `null` / absent = uncategorized. */
  categoryKey?: string | null;
}

/**
 * A busy interval on one resource. `units` = units it consumes (a DB booking's
 * `quantity`); absent = the whole resource (Google busy / closure blocks).
 */
export interface BusyInterval extends TimeInterval {
  units?: number;
  /** Calendar closure (`CLOSED` / `BLOCKED` / `OFF` / `ՓԱԿ Է`). */
  closure?: boolean;
}

/**
 * Floating `[Category]` Google blocks: each block takes one unit from the
 * pooled free units of `resourceIds` (the category's resources on that
 * calendar) without being pinned to a specific resource.
 */
export interface CategoryPool {
  resourceIds: readonly string[];
  blocks: readonly TimeInterval[];
}

export type ClosedReason = 'BUSINESS_HOURS' | 'CALENDAR_CLOSURE';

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

function widenBy<T extends TimeInterval>(b: T, bufferMs: number): T {
  return {
    ...b,
    start: new Date(b.start.getTime() - bufferMs),
    end: new Date(b.end.getTime() + bufferMs),
  };
}

/** Units in use at instant `p` (half-open `[start, end)`), capped at `cap`. */
function usedAt(busy: readonly BusyInterval[], p: number, cap: number): number {
  let used = 0;
  for (const b of busy) {
    if (b.start.getTime() <= p && b.end.getTime() > p) {
      if (b.units === undefined) return cap;
      used += b.units;
    }
  }
  return Math.min(used, cap);
}

/**
 * Sweep points of `interval`: its start plus every block start strictly
 * inside it. Usage only grows at block starts, so the minimum free capacity
 * over the interval is reached at one of these points.
 */
function sweepPoints(interval: TimeInterval, blocks: readonly TimeInterval[]): number[] {
  const s = interval.start.getTime();
  const e = interval.end.getTime();
  const points = new Set<number>([s]);
  for (const b of blocks) {
    const t = b.start.getTime();
    if (t > s && t < e) points.add(t);
  }
  return [...points];
}

/**
 * Free units of one resource over `[start, end)`: `unitCapacity` minus the
 * PEAK concurrent usage (not the naive overlap sum), busy intervals widened
 * by `bufferMinutes`. A full block (no `units`) leaves 0.
 */
export function freeUnits(
  resource: Pick<AvailabilityResource, 'unitCapacity'>,
  interval: TimeInterval,
  busy: readonly BusyInterval[],
  bufferMinutes: number,
): number {
  const cap = resource.unitCapacity ?? 1;
  const bufferMs = bufferMinutes * MINUTE_MS;
  const relevant = busy
    .map((b) => widenBy(b, bufferMs))
    .filter((b) => intervalsOverlap(interval, b));
  if (relevant.some((b) => b.units === undefined)) return 0;
  let peak = 0;
  for (const p of sweepPoints(interval, relevant)) peak = Math.max(peak, usedAt(relevant, p, cap));
  return Math.max(0, cap - peak);
}

/** Lowest pooled free units of a category pool over `interval`. */
function poolFreeUnits(
  pool: CategoryPool,
  resourcesById: ReadonlyMap<string, AvailabilityResource>,
  interval: TimeInterval,
  busyByResource: ReadonlyMap<string, readonly BusyInterval[]>,
  bufferMinutes: number,
): number {
  const bufferMs = bufferMinutes * MINUTE_MS;
  const members = pool.resourceIds.flatMap((id) => {
    const r = resourcesById.get(id);
    if (r === undefined) return [];
    const busy = (busyByResource.get(id) ?? [])
      .map((b) => widenBy(b, bufferMs))
      .filter((b) => intervalsOverlap(interval, b));
    return [{ cap: r.unitCapacity ?? 1, busy }];
  });
  const floating = pool.blocks
    .map((b) => widenBy(b, bufferMs))
    .filter((b) => intervalsOverlap(interval, b));
  if (floating.length === 0) return Infinity;
  const points = sweepPoints(interval, [...floating, ...members.flatMap((m) => m.busy)]);
  let lowest = Infinity;
  for (const p of points) {
    const free = members.reduce((sum, m) => sum + (m.cap - usedAt(m.busy, p, m.cap)), 0);
    const taken = floating.filter((b) => b.start.getTime() <= p && b.end.getTime() > p).length;
    lowest = Math.min(lowest, free - taken);
  }
  return lowest;
}

export interface UnitAllocationInput {
  interval: TimeInterval;
  busyIntervalsByResource: ReadonlyMap<string, readonly BusyInterval[]>;
  bufferMinutes: number;
  /** Units requested (default 1). */
  quantity?: number;
  /** All pools of the tenant; a pool only constrains its own member resources. */
  categoryPools?: readonly CategoryPool[];
  /** Every active resource (pool members may sit outside the candidate list). */
  allResources?: readonly AvailabilityResource[];
}

/**
 * Candidates (order kept) with at least `quantity` free units over the
 * interval, whose category pools also still have `quantity` free units.
 */
export function freeResourceIds(
  candidates: readonly AvailabilityResource[],
  input: UnitAllocationInput,
): string[] {
  const quantity = input.quantity ?? 1;
  const pools = input.categoryPools ?? [];
  const byId = new Map([...(input.allResources ?? []), ...candidates].map((r) => [r.id, r]));
  const poolFree = new Map<CategoryPool, number>();
  const poolOk = (pool: CategoryPool): boolean => {
    let free = poolFree.get(pool);
    if (free === undefined) {
      free = poolFreeUnits(
        pool,
        byId,
        input.interval,
        input.busyIntervalsByResource,
        input.bufferMinutes,
      );
      poolFree.set(pool, free);
    }
    return free >= quantity;
  };
  return candidates
    .filter(
      (r) =>
        freeUnits(
          r,
          input.interval,
          input.busyIntervalsByResource.get(r.id) ?? [],
          input.bufferMinutes,
        ) >= quantity && pools.every((pool) => !pool.resourceIds.includes(r.id) || poolOk(pool)),
    )
    .map((r) => r.id);
}

/**
 * Category eligibility: an uncategorized service may use every resource; a
 * categorized one only resources of the same category — uncategorized
 * resources are a fallback ONLY when no active resource carries that category
 * (a full `Suite` never overflows onto an untagged `Default`).
 */
export function eligibleByCategory<T extends AvailabilityResource>(
  resources: readonly T[],
  serviceCategoryKey: string | null | undefined,
): T[] {
  if (serviceCategoryKey === null || serviceCategoryKey === undefined) return [...resources];
  const matching = resources.filter((r) => r.categoryKey === serviceCategoryKey);
  if (matching.length > 0) return matching;
  return resources.filter((r) => r.categoryKey === null || r.categoryKey === undefined);
}

/** True when the closure blocks of `busy` cover the whole `window`. */
export function closuresCover(busy: readonly BusyInterval[], window: TimeInterval): boolean {
  const closures = busy
    .filter((b) => b.closure === true)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  let cursor = window.start.getTime();
  for (const c of closures) {
    if (c.start.getTime() > cursor) break;
    cursor = Math.max(cursor, c.end.getTime());
    if (cursor >= window.end.getTime()) return true;
  }
  return cursor >= window.end.getTime();
}

function closureOverlaps(busy: readonly BusyInterval[], window: TimeInterval): boolean {
  return busy.some((b) => b.closure === true && intervalsOverlap(b, window));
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

/** Shared unit / category inputs of every availability computation. */
export interface UnitAvailabilityOptions {
  /** Units requested per booking (default 1). */
  quantity?: number;
  /** Normalized service category (see `eligibleByCategory`). */
  serviceCategoryKey?: string | null;
  /** Floating `[Category]` Google blocks. */
  categoryPools?: readonly CategoryPool[];
  /** Every active resource (pool members outside `resources`); defaults to `resources`. */
  allResources?: readonly AvailabilityResource[];
}

export interface HourlyAvailabilityInput extends UnitAvailabilityOptions {
  /** Local calendar date in the tenant timezone (`YYYY-MM-DD`). */
  date: string;
  timezone: string;
  businessHours: BusinessHours;
  durationMinutes: number;
  bufferMinutes: number;
  now: Date;
  resources: readonly AvailabilityResource[];
  /** Busy intervals keyed by resource id (DB bookings + that resource's calendar). */
  busyIntervalsByResource: ReadonlyMap<string, readonly BusyInterval[]>;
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
  /** Why the day is closed (`null` when open). */
  closedReason: ClosedReason | null;
  /** A calendar closure removes at least part of the day. */
  closureOverlapped: boolean;
  slots: HourlySlot[];
}

/**
 * Opening window of a local date: `[open, close)` of its weekday, or the whole
 * local day in 24/7 mode (23 h / 25 h on DST days); `null` on a closed day.
 */
export function openingWindow(
  date: string,
  timezone: string,
  businessHours: BusinessHours,
  is24x7: boolean | undefined,
): TimeInterval | null {
  if (is24x7 === true) {
    return {
      start: zonedDateTimeToUtc(date, '00:00', timezone),
      end: zonedDateTimeToUtc(addLocalDays(date, 1), '00:00', timezone),
    };
  }
  const day = businessHours[weekdayOfLocalDate(date)];
  if (!day.enabled) return null;
  return {
    start: zonedDateTimeToUtc(date, day.open, timezone),
    end: zonedDateTimeToUtc(date, day.close, timezone),
  };
}

/**
 * Candidate start instants of a local date: real instants stepped from local
 * midnight in 24/7 mode (so DST days yield exactly their hours), otherwise
 * wall-clock steps from opening such that `durationMinutes` ends by closing.
 */
export function candidateStarts(
  date: string,
  timezone: string,
  businessHours: BusinessHours,
  is24x7: boolean | undefined,
  durationMinutes: number,
  stepMinutes: number,
): Date[] {
  const starts: Date[] = [];
  if (is24x7 === true) {
    const window = openingWindow(date, timezone, businessHours, true);
    if (window === null) return starts;
    for (let t = window.start.getTime(); t < window.end.getTime(); t += stepMinutes * MINUTE_MS) {
      starts.push(new Date(t));
    }
    return starts;
  }
  const day = businessHours[weekdayOfLocalDate(date)];
  if (!day.enabled) return starts;
  const openMin = toMinutes(day.open);
  const closeMin = toMinutes(day.close);
  for (let m = openMin; m + durationMinutes <= closeMin; m += stepMinutes) {
    const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    starts.push(zonedDateTimeToUtc(date, time, timezone));
  }
  return starts;
}

/** Resources a booking may use: category first, then guest capacity (best fit first). */
export function bookableResources<T extends AvailabilityResource>(
  resources: readonly T[],
  serviceCategoryKey: string | null | undefined,
  guests: number | undefined,
): T[] {
  return eligibleResources(eligibleByCategory(resources, serviceCategoryKey), guests);
}

/**
 * Slot generation for HOURLY (specialists / rooms / courts) and TABLE
 * (restaurants: `partySize` vs table capacity) modes. Excludes closed days,
 * slots that would run past closing, slots starting before
 * `now + minLeadMinutes`, and resources without `quantity` free units (peak
 * concurrency, busy intervals widened by the buffer). A busy resource never
 * blocks another resource, except through a shared `[Category]` pool.
 */
export function computeHourlyAvailability(
  input: HourlyAvailabilityInput,
): HourlyAvailabilityResult {
  const step = input.slotStepMinutes ?? DEFAULT_SLOT_STEP_MINUTES;
  const lead = input.minLeadMinutes ?? DEFAULT_MIN_LEAD_MINUTES;
  if (input.durationMinutes <= 0 || step <= 0) {
    throw new RangeError('durationMinutes and slotStepMinutes must be positive');
  }
  const window = openingWindow(input.date, input.timezone, input.businessHours, input.is24x7);
  if (window === null) {
    return {
      date: input.date,
      closed: true,
      closedReason: 'BUSINESS_HOURS',
      closureOverlapped: false,
      slots: [],
    };
  }
  const candidates = bookableResources(input.resources, input.serviceCategoryKey, input.partySize);
  const busyOf = (id: string) => input.busyIntervalsByResource.get(id) ?? [];
  const closureOverlapped = candidates.some((r) => closureOverlaps(busyOf(r.id), window));
  if (candidates.length > 0 && candidates.every((r) => closuresCover(busyOf(r.id), window))) {
    return {
      date: input.date,
      closed: true,
      closedReason: 'CALENDAR_CLOSURE',
      closureOverlapped: true,
      slots: [],
    };
  }
  const earliestStart = input.now.getTime() + lead * MINUTE_MS;
  const slots: HourlySlot[] = [];
  const starts = candidateStarts(
    input.date,
    input.timezone,
    input.businessHours,
    input.is24x7,
    input.durationMinutes,
    step,
  );
  for (const start of starts) {
    if (start.getTime() < earliestStart) continue;
    const slot = { start, end: new Date(start.getTime() + input.durationMinutes * MINUTE_MS) };
    const resourceIds = freeResourceIds(candidates, {
      interval: slot,
      busyIntervalsByResource: input.busyIntervalsByResource,
      bufferMinutes: input.bufferMinutes,
      ...(input.quantity !== undefined && { quantity: input.quantity }),
      ...(input.categoryPools !== undefined && { categoryPools: input.categoryPools }),
      allResources: input.allResources ?? input.resources,
    });
    if (resourceIds.length > 0) {
      slots.push({ startAt: slot.start.toISOString(), endAt: slot.end.toISOString(), resourceIds });
    }
  }
  return { date: input.date, closed: false, closedReason: null, closureOverlapped, slots };
}

export type MultiDayRejection =
  'INVALID_DATES' | 'CHECKOUT_NOT_AFTER_CHECKIN' | 'STAY_TOO_LONG' | 'CHECKIN_IN_PAST';

export interface MultiDayAvailabilityInput extends UnitAvailabilityOptions {
  checkInDate: string;
  checkOutDate: string;
  checkInTime: string;
  checkOutTime: string;
  timezone: string;
  now: Date;
  resources: readonly AvailabilityResource[];
  busyIntervalsByResource: ReadonlyMap<string, readonly BusyInterval[]>;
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
      /** A calendar closure overlaps the stay on at least one eligible room. */
      closureOverlapped: boolean;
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
  const rooms = bookableResources(
    input.resources.filter((r) => r.kind === 'ROOM'),
    input.serviceCategoryKey,
    totalGuests,
  );
  const stayInterval = { start, end };
  const resourceIds = freeResourceIds(rooms, {
    interval: stayInterval,
    busyIntervalsByResource: input.busyIntervalsByResource,
    bufferMinutes: 0,
    ...(input.quantity !== undefined && { quantity: input.quantity }),
    ...(input.categoryPools !== undefined && { categoryPools: input.categoryPools }),
    allResources: input.allResources ?? input.resources,
  });
  return {
    ok: true,
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    nightsCount: stay.nightsCount,
    totalPriceMinor: stay.nightsCount * input.unitPriceMinor * (input.quantity ?? 1),
    totalGuests,
    resourceIds,
    closureOverlapped: rooms.some((r) =>
      closureOverlaps(input.busyIntervalsByResource.get(r.id) ?? [], stayInterval),
    ),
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
