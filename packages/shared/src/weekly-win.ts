import { z } from 'zod';
import {
  addLocalDays,
  parseLocalDate,
  toLocalDate,
  toLocalTime,
  weekdayOfLocalDate,
  zonedDateTimeToUtc,
} from './availability';

/** BullMQ queue of the Weekly Win email (hourly tick + per-tenant sends). */
export const WEEKLY_WIN_QUEUE = 'weekly-win';
export const WEEKLY_WIN_TICK_JOB = 'weekly-win-tick';
export const WEEKLY_WIN_SEND_JOB = 'weekly-win-send';
/** Every hour at minute 0 (UTC); every IANA offset hits local Friday 20:xx exactly once. */
export const WEEKLY_WIN_TICK_PATTERN = '0 * * * *';
/** Local send window: Friday 20:00–20:59 in the workspace timezone. */
export const WEEKLY_WIN_LOCAL_WEEKDAY = 'fri';
export const WEEKLY_WIN_LOCAL_HOUR = 20;

export const IsoWeekSchema = z.string().regex(/^\d{4}-W\d{2}$/, { error: 'Expected YYYY-Www' });

export const WeeklyWinTickPayloadSchema = z.object({ correlationId: z.string().min(1).max(200) });
export type WeeklyWinTickPayload = z.infer<typeof WeeklyWinTickPayloadSchema>;

export const WeeklyWinSendPayloadSchema = z.object({
  tenantId: z.uuid(),
  isoWeek: IsoWeekSchema,
  correlationId: z.string().min(1).max(200),
});
export type WeeklyWinSendPayload = z.infer<typeof WeeklyWinSendPayloadSchema>;

function requireLocalDate(date: string): { year: number; month: number; day: number } {
  const parts = parseLocalDate(date);
  if (parts === null) throw new RangeError(`Invalid local date: ${date}`);
  return parts;
}

/** ISO-8601 week label (`2026-W51`) of a local calendar date. */
export function isoWeekOf(date: string): string {
  const { year, month, day } = requireLocalDate(date);
  // Pure calendar math on a UTC-noon anchor (no timezone involved).
  const anchor = new Date(Date.UTC(year, month - 1, day, 12));
  const isoDay = anchor.getUTCDay() === 0 ? 7 : anchor.getUTCDay();
  // The Thursday of this week decides the ISO year.
  anchor.setUTCDate(anchor.getUTCDate() + 4 - isoDay);
  const isoYear = anchor.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1, 12);
  const week = Math.floor((anchor.getTime() - yearStart) / 86_400_000 / 7) + 1;
  return `${String(isoYear)}-W${String(week).padStart(2, '0')}`;
}

/** Local Monday (YYYY-MM-DD) of the ISO week containing `date`. */
export function mondayOf(date: string): string {
  const { year, month, day } = requireLocalDate(date);
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
  return addLocalDays(date, -((weekday + 6) % 7));
}

export interface WeeklyWinWindow {
  /** True during local Friday 20:00–20:59. */
  due: boolean;
  localDate: string;
  isoWeek: string;
}

/** Whether `now` falls in the workspace's Friday 20:xx send window. */
export function weeklyWinWindow(now: Date, timezone: string): WeeklyWinWindow {
  const localDate = toLocalDate(now, timezone);
  const hour = Number.parseInt(toLocalTime(now, timezone).slice(0, 2), 10);
  return {
    due:
      weekdayOfLocalDate(localDate) === WEEKLY_WIN_LOCAL_WEEKDAY && hour === WEEKLY_WIN_LOCAL_HOUR,
    localDate,
    isoWeek: isoWeekOf(localDate),
  };
}

export interface WeeklyWinRanges {
  /** Local Monday 00:00 of this week → `now`: AI-acquired customers. */
  thisWeek: { start: Date; end: Date };
  /** Next local Monday 00:00 → the Monday after: upcoming bookings. */
  nextWeek: { start: Date; end: Date };
}

/** UTC instants of the Weekly Win metric ranges in the workspace timezone (DST-safe). */
export function weeklyWinRanges(now: Date, timezone: string): WeeklyWinRanges {
  const monday = mondayOf(toLocalDate(now, timezone));
  const nextMonday = addLocalDays(monday, 7);
  return {
    thisWeek: { start: zonedDateTimeToUtc(monday, '00:00', timezone), end: now },
    nextWeek: {
      start: zonedDateTimeToUtc(nextMonday, '00:00', timezone),
      end: zonedDateTimeToUtc(addLocalDays(nextMonday, 7), '00:00', timezone),
    },
  };
}
