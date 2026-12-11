import type { CalendarProviderMode, TimeInterval } from '@stratosfera/shared';

export const CALENDAR_HTTP_TIMEOUT_MS = 10_000;

export interface OAuthTokens {
  accessToken: string;
  /** Google omits it on refresh (keep the stored one) and on re-consent without `prompt`. */
  refreshToken: string | null;
  expiresAt: Date;
  scope: string | null;
}

export interface ProviderCalendar {
  id: string;
  summary: string;
  primary: boolean;
}

export interface CalendarEventInput {
  summary: string;
  description: string;
  startAt: Date;
  endAt: Date;
  timezone: string;
}

/** Pluggable calendar backend (Google Calendar or a deterministic offline mock). */
export interface CalendarProvider {
  readonly mode: CalendarProviderMode;
  buildAuthorizationUrl(state: string): string;
  exchangeCode(code: string, signal?: AbortSignal): Promise<OAuthTokens>;
  refreshAccessToken(refreshToken: string, signal?: AbortSignal): Promise<OAuthTokens>;
  listCalendars(accessToken: string, signal?: AbortSignal): Promise<ProviderCalendar[]>;
  /** Busy intervals per calendar id within `[timeMin, timeMax)`. */
  getBusyIntervals(
    accessToken: string,
    query: { calendarIds: readonly string[]; timeMin: Date; timeMax: Date; timezone: string },
    signal?: AbortSignal,
  ): Promise<Map<string, TimeInterval[]>>;
  createEvent(
    accessToken: string,
    calendarId: string,
    event: CalendarEventInput,
    signal?: AbortSignal,
  ): Promise<{ eventId: string }>;
  updateEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    event: CalendarEventInput,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Idempotent: an already-deleted event is not an error. */
  deleteEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

export type CalendarProviderErrorKind =
  'invalid_grant' | 'unauthorized' | 'timeout' | 'network' | 'http_error' | 'invalid_response';

/** Typed provider failure; `message` is internal (logged), never returned to clients. */
export class CalendarProviderError extends Error {
  readonly kind: CalendarProviderErrorKind;
  readonly httpStatus: number | undefined;

  constructor(
    kind: CalendarProviderErrorKind,
    message: string,
    options: { cause?: unknown; httpStatus?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'CalendarProviderError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
  }
}
