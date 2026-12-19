import { describe, expect, it } from 'vitest';
import {
  CALENDAR_PRIVATE_BOOKING_ID,
  type CalendarEventLite,
  categoryTagOf,
  categoryTitlePrefix,
  classifyCalendarEvents,
  isClosureTitle,
} from '../calendar-blocks';

const TZ = 'Asia/Yerevan';

function ev(summary: string, extra: Partial<CalendarEventLite> = {}): CalendarEventLite {
  return {
    id: `e-${summary}`,
    status: 'confirmed',
    transparent: false,
    summary,
    start: { dateTime: '2026-12-14T10:00:00+04:00' },
    end: { dateTime: '2026-12-14T11:00:00+04:00' },
    privateProps: {},
    ...extra,
  };
}

const classify = (events: CalendarEventLite[], own: string[] = []) =>
  classifyCalendarEvents(events, { timezone: TZ, ownEventIds: new Set(own) });

describe('closure keywords', () => {
  it.each([
    'CLOSED',
    'closed for renovation',
    'Blocked',
    'Day OFF',
    'ՓԱԿ Է',
    'Այսօր փակ է',
    '[Spa] CLOSED',
  ])('matches %s', (title) => {
    expect(isClosureTitle(title)).toBe(true);
  });

  it.each(['Office hours', 'Coffee break', 'Offer call', 'Unblocked', 'Փակագիծ'])(
    'does not match %s',
    (title) => {
      expect(isClosureTitle(title)).toBe(false);
    },
  );
});

describe('category tags', () => {
  it('normalizes [ Massage ] and ignores the rest of the title', () => {
    expect(categoryTagOf('[ Massage ] Anna')).toBe('massage');
    expect(categoryTagOf('Anna [Massage]')).toBeNull();
    expect(categoryTitlePrefix('  Suite ')).toBe('[Suite] ');
    expect(categoryTitlePrefix(null)).toBe('');
  });
});

describe('classifyCalendarEvents', () => {
  it('skips cancelled events', () => {
    const r = classify([ev('Busy', { status: 'cancelled' })]);
    expect(r.fullBlocks).toHaveLength(0);
  });

  it('skips app-created events by private props even after a title edit', () => {
    const r = classify([
      ev('Owner renamed it', { privateProps: { [CALENDAR_PRIVATE_BOOKING_ID]: 'b1' } }),
    ]);
    expect(r.fullBlocks).toHaveLength(0);
    expect(r.categoryBlocks.size).toBe(0);
  });

  it('skips legacy app events by known event id', () => {
    const r = classify([ev('Haircut — Ani', { id: 'legacy-1' })], ['legacy-1']);
    expect(r.fullBlocks).toHaveLength(0);
  });

  it('closures block even when marked Free; scope follows the tag', () => {
    const r = classify([ev('CLOSED', { transparent: true }), ev('[Massage] OFF', { id: 'x2' })]);
    expect(r.closures.map((c) => c.categoryKey)).toEqual([null, 'massage']);
  });

  it('skips Free non-keyword notes', () => {
    const r = classify([ev('Call supplier', { transparent: true })]);
    expect(r.fullBlocks).toHaveLength(0);
  });

  it('tagged events consume one unit of the category; untagged block everything', () => {
    const r = classify([ev('[Massage] Anna'), ev('Dentist')]);
    expect(r.categoryBlocks.get('massage')).toHaveLength(1);
    expect(r.fullBlocks).toHaveLength(1);
  });

  it('pins all-day events to the tenant timezone', () => {
    const r = classify([
      ev('ՓԱԿ Է', {
        transparent: true,
        start: { date: '2026-12-14' },
        end: { date: '2026-12-15' },
      }),
    ]);
    expect(r.closures[0]?.start.toISOString()).toBe('2026-12-13T20:00:00.000Z');
    expect(r.closures[0]?.end.toISOString()).toBe('2026-12-14T20:00:00.000Z');
  });

  it('handles a DST day for all-day events (America/New_York)', () => {
    const r = classifyCalendarEvents(
      [ev('CLOSED', { start: { date: '2026-03-08' }, end: { date: '2026-03-09' } })],
      { timezone: 'America/New_York', ownEventIds: new Set() },
    );
    const c = r.closures[0];
    expect(c?.start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(c?.end.toISOString()).toBe('2026-03-09T04:00:00.000Z'); // 23 h day
  });
});
