/**
 * Pure classification of Google Calendar events into availability blocks
 * (Phase 2.5 / Module 2). No I/O: the API fetches `events.list` pages and
 * hands the normalized events here. Event titles are only inspected in
 * memory — never logged or returned.
 */
import { zonedDateTimeToUtc, type TimeInterval } from './availability';
import { categoryKey } from './categories';

/** Private extended property keys stamped on every app-created event. */
export const CALENDAR_PRIVATE_BOOKING_ID = 'stratosferaBookingId';
export const CALENDAR_PRIVATE_RESOURCE_ID = 'stratosferaResourceId';
export const CALENDAR_PRIVATE_COMBO_GROUP_ID = 'stratosferaComboGroupId';

export type CalendarEventTime = { dateTime: string } | { date: string };

/** Provider-neutral event as returned by `CalendarProvider.listEvents`. */
export interface CalendarEventLite {
  id: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  /** Google "Show as: Free". */
  transparent: boolean;
  summary: string;
  start: CalendarEventTime;
  end: CalendarEventTime;
  privateProps: Readonly<Record<string, string>>;
}

export interface CalendarClosure extends TimeInterval {
  /** `null` → closes every resource of the calendar; otherwise only that category. */
  categoryKey: string | null;
}

export interface CalendarBlocks {
  /** `CLOSED` / `BLOCKED` / `OFF` / `ՓԱԿ Է` events (blocking even when marked Free). */
  closures: CalendarClosure[];
  /** Untagged busy events: block every resource bound to the calendar (fail-closed). */
  fullBlocks: TimeInterval[];
  /** `[Category] …` events: each consumes exactly one unit of that category. */
  categoryBlocks: Map<string, TimeInterval[]>;
}

const CLOSURE_KEYWORD_RE = /(?<![\p{L}\p{N}])(?:CLOSED|BLOCKED|OFF|ՓԱԿ\s+Է)(?![\p{L}\p{N}])/u;
const CATEGORY_TAG_RE = /^\s*\[([^\][]{1,60})\]/u;

/** True when the title carries a closure keyword (case-insensitive, whole word). */
export function isClosureTitle(summary: string): boolean {
  return CLOSURE_KEYWORD_RE.test(summary.normalize('NFC').toUpperCase());
}

/** Normalized key of a leading `[Category]` tag, or `null`. */
export function categoryTagOf(summary: string): string | null {
  const match = CATEGORY_TAG_RE.exec(summary.normalize('NFC'));
  return match?.[1] === undefined ? null : categoryKey(match[1]);
}

/** `[Category] ` prefix for an app-created event title (empty when no category). */
export function categoryTitlePrefix(category: string | null | undefined): string {
  const cleaned = category?.normalize('NFC').replace(/\s+/g, ' ').trim() ?? '';
  return cleaned === '' ? '' : `[${cleaned}] `;
}

/**
 * All-day events carry a floating date: they are pinned to the tenant's IANA
 * timezone (local midnight → local midnight of the exclusive end date).
 */
function toInstant(time: CalendarEventTime, timezone: string): Date | null {
  if ('dateTime' in time) {
    const ms = Date.parse(time.dateTime);
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  try {
    return zonedDateTimeToUtc(time.date, '00:00', timezone);
  } catch (err: unknown) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

export interface ClassifyOptions {
  timezone: string;
  /** `externalCalendarEventId`s of this tenant's bookings (pre-extendedProperties events). */
  ownEventIds: ReadonlySet<string>;
}

/**
 * Rules, in order:
 * 1. cancelled → ignored;
 * 2. app-created (private `stratosferaBookingId`, or a known booking event id)
 *    → ignored: Postgres already holds that booking (no double counting, even
 *    after the owner edits the title);
 * 3. closure keyword → closure, EVEN when marked Free (all-day events default
 *    to Free); scoped to the `[Category]` when tagged, else the whole calendar;
 * 4. other Free (transparent) events → ignored (owner notes);
 * 5. `[Category] …` → one unit of that category;
 * 6. anything else → full block of the calendar (fail-closed).
 */
export function classifyCalendarEvents(
  events: readonly CalendarEventLite[],
  options: ClassifyOptions,
): CalendarBlocks {
  const blocks: CalendarBlocks = { closures: [], fullBlocks: [], categoryBlocks: new Map() };
  for (const event of events) {
    if (event.status === 'cancelled') continue;
    if (
      event.privateProps[CALENDAR_PRIVATE_BOOKING_ID] !== undefined ||
      options.ownEventIds.has(event.id)
    ) {
      continue;
    }
    const start = toInstant(event.start, options.timezone);
    const end = toInstant(event.end, options.timezone);
    if (start === null || end === null || end.getTime() <= start.getTime()) continue;
    const tag = categoryTagOf(event.summary);
    if (isClosureTitle(event.summary)) {
      blocks.closures.push({ start, end, categoryKey: tag });
      continue;
    }
    if (event.transparent) continue;
    if (tag !== null) {
      const list = blocks.categoryBlocks.get(tag) ?? [];
      list.push({ start, end });
      blocks.categoryBlocks.set(tag, list);
      continue;
    }
    blocks.fullBlocks.push({ start, end });
  }
  return blocks;
}
