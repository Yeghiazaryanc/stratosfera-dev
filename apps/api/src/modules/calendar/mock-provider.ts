import { createHash, randomBytes } from 'node:crypto';
import {
  type TimeInterval,
  addLocalDays,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import type {
  CalendarEventInput,
  CalendarProvider,
  OAuthTokens,
  ProviderCalendar,
} from './calendar-provider';

export const MOCK_AUTH_CODE = 'mock-auth-code';
export const MOCK_CALLBACK_PATH = '/api/v1/integrations/google/callback';
const MOCK_TOKEN_TTL_MS = 60 * 60 * 1000;

export const MOCK_CALENDARS: readonly ProviderCalendar[] = [
  { id: 'primary', summary: 'Primary calendar (mock)', primary: true },
  { id: 'room-2', summary: 'Room 2 (mock)', primary: false },
];

/** Calendar that carries the deterministic 13:00–14:00 local lunch block. */
export const MOCK_LUNCH_CALENDAR_ID = 'primary';
export const MOCK_LUNCH = { start: '13:00', end: '14:00' } as const;

/** Deterministic UUID-shaped id from arbitrary input (stable across runs). */
function stableUuid(input: string): string {
  const hex = createHash('sha256').update(input).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Offline stand-in used when GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are unset
 * or CALENDAR_PROVIDER=mock. The OAuth "consent screen" is a relative redirect
 * straight to our own callback, so the full connect + sync flow works locally
 * and in demos without any Google project.
 */
export class MockCalendarProvider implements CalendarProvider {
  readonly mode = 'mock' as const;
  private readonly now: () => Date;

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  buildAuthorizationUrl(state: string): string {
    const params = new URLSearchParams({ state, code: MOCK_AUTH_CODE });
    return `${MOCK_CALLBACK_PATH}?${params.toString()}`;
  }

  exchangeCode(): Promise<OAuthTokens> {
    return Promise.resolve(this.issueTokens(true));
  }

  refreshAccessToken(): Promise<OAuthTokens> {
    return Promise.resolve(this.issueTokens(false));
  }

  listCalendars(): Promise<ProviderCalendar[]> {
    return Promise.resolve(MOCK_CALENDARS.map((c) => ({ ...c })));
  }

  getBusyIntervals(
    _accessToken: string,
    query: { calendarIds: readonly string[]; timeMin: Date; timeMax: Date; timezone: string },
  ): Promise<Map<string, TimeInterval[]>> {
    const result = new Map<string, TimeInterval[]>();
    for (const id of query.calendarIds) {
      if (id !== MOCK_LUNCH_CALENDAR_ID) {
        result.set(id, []);
        continue;
      }
      const busy: TimeInterval[] = [];
      const lastDate = toLocalDate(query.timeMax, query.timezone);
      for (
        let date = toLocalDate(query.timeMin, query.timezone);
        date <= lastDate;
        date = addLocalDays(date, 1)
      ) {
        const lunch = {
          start: zonedDateTimeToUtc(date, MOCK_LUNCH.start, query.timezone),
          end: zonedDateTimeToUtc(date, MOCK_LUNCH.end, query.timezone),
        };
        if (lunch.start < query.timeMax && lunch.end > query.timeMin) busy.push(lunch);
      }
      result.set(id, busy);
    }
    return Promise.resolve(result);
  }

  createEvent(
    _accessToken: string,
    calendarId: string,
    event: CalendarEventInput,
  ): Promise<{ eventId: string }> {
    const seed = `${calendarId}|${event.startAt.toISOString()}|${event.endAt.toISOString()}|${event.summary}`;
    return Promise.resolve({ eventId: `mock_evt_${stableUuid(seed)}` });
  }

  updateEvent(): Promise<void> {
    return Promise.resolve();
  }

  deleteEvent(): Promise<void> {
    return Promise.resolve();
  }

  private issueTokens(withRefresh: boolean): OAuthTokens {
    const nonce = randomBytes(12).toString('base64url');
    return {
      accessToken: `mock-access-${nonce}`,
      refreshToken: withRefresh ? `mock-refresh-${nonce}` : null,
      expiresAt: new Date(this.now().getTime() + MOCK_TOKEN_TTL_MS),
      scope: 'mock',
    };
  }
}
