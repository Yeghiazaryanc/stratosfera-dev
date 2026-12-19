import type { CalendarEventLite, CalendarProviderMode } from '@stratosfera/shared';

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
  /** `extendedProperties.private` (booking / resource / combo ids — never PII). */
  privateProps: Readonly<Record<string, string>>;
}

export interface ListEventsQuery {
  calendarId: string;
  timeMin: Date;
  timeMax: Date;
  /** Tenant IANA timezone (all-day events are pinned to it). */
  timezone: string;
}

/** Pluggable calendar backend (Google Calendar or a deterministic offline mock). */
export interface CalendarProvider {
  readonly mode: CalendarProviderMode;
  buildAuthorizationUrl(state: string): string;
  exchangeCode(code: string, signal?: AbortSignal): Promise<OAuthTokens>;
  refreshAccessToken(refreshToken: string, signal?: AbortSignal): Promise<OAuthTokens>;
  listCalendars(accessToken: string, signal?: AbortSignal): Promise<ProviderCalendar[]>;
  /**
   * Single (expanded recurring) events overlapping `[timeMin, timeMax)`,
   * all pages. Titles are returned for in-memory classification only.
   */
  listEvents(
    accessToken: string,
    query: ListEventsQuery,
    signal?: AbortSignal,
  ): Promise<CalendarEventLite[]>;
  /** App-created event of a booking (private-property lookup), or null. */
  findEventByBookingId(
    accessToken: string,
    calendarId: string,
    bookingId: string,
    signal?: AbortSignal,
  ): Promise<string | null>;
  createEvent(
    accessToken: string,
    calendarId: string,
    event: CalendarEventInput,
    signal?: AbortSignal,
  ): Promise<{ eventId: string }>;
  /** Throws `CalendarProviderError('not_found')` when the event no longer exists. */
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
  | 'invalid_grant'
  | 'unauthorized'
  | 'not_found'
  | 'timeout'
  | 'network'
  | 'http_error'
  | 'invalid_response';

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
