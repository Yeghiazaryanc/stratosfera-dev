import type { TimeInterval } from '@stratosfera/shared';
import { z } from 'zod';
import {
  CALENDAR_HTTP_TIMEOUT_MS,
  type CalendarEventInput,
  type CalendarProvider,
  CalendarProviderError,
  type OAuthTokens,
  type ProviderCalendar,
} from './calendar-provider';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://www.googleapis.com/calendar/v3';
/** Events read/write + calendar list / free-busy read (Google "Limited Use" minimal set). */
export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  token_type: z.string(),
});

const TokenErrorSchema = z.object({ error: z.string() });

const CalendarListSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        summary: z.string().default(''),
        primary: z.boolean().optional(),
      }),
    )
    .default([]),
});

const FreeBusySchema = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      busy: z
        .array(
          z.object({
            start: z.iso.datetime({ offset: true }),
            end: z.iso.datetime({ offset: true }),
          }),
        )
        .default([]),
      errors: z.array(z.object({ reason: z.string() })).optional(),
    }),
  ),
});

const EventSchema = z.object({ id: z.string().min(1) });

export interface GoogleCalendarProviderOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

/** Google Calendar over native fetch (no `googleapis` SDK). */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly mode = 'google' as const;
  private readonly options: GoogleCalendarProviderOptions;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(options: GoogleCalendarProviderOptions) {
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? CALENDAR_HTTP_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  buildAuthorizationUrl(state: string): string {
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      response_type: 'code',
      scope: GOOGLE_CALENDAR_SCOPES.join(' '),
      access_type: 'offline',
      // Forces a refresh_token on every consent so reconnects always get one.
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    }).toString();
    return url.toString();
  }

  async exchangeCode(code: string, signal?: AbortSignal): Promise<OAuthTokens> {
    return this.tokenRequest(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.options.redirectUri,
      },
      signal,
    );
  }

  async refreshAccessToken(refreshToken: string, signal?: AbortSignal): Promise<OAuthTokens> {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }, signal);
  }

  async listCalendars(accessToken: string, signal?: AbortSignal): Promise<ProviderCalendar[]> {
    const json = await this.apiRequest(
      accessToken,
      'GET',
      '/users/me/calendarList?minAccessRole=writer&maxResults=250',
      undefined,
      signal,
    );
    const parsed = this.validate(CalendarListSchema, json, 'calendarList');
    return parsed.items.map((c) => ({ id: c.id, summary: c.summary, primary: c.primary === true }));
  }

  async getBusyIntervals(
    accessToken: string,
    query: { calendarIds: readonly string[]; timeMin: Date; timeMax: Date; timezone: string },
    signal?: AbortSignal,
  ): Promise<Map<string, TimeInterval[]>> {
    const result = new Map<string, TimeInterval[]>();
    if (query.calendarIds.length === 0) return result;
    const json = await this.apiRequest(
      accessToken,
      'POST',
      '/freeBusy',
      {
        timeMin: query.timeMin.toISOString(),
        timeMax: query.timeMax.toISOString(),
        timeZone: query.timezone,
        items: query.calendarIds.map((id) => ({ id })),
      },
      signal,
    );
    const parsed = this.validate(FreeBusySchema, json, 'freeBusy');
    for (const id of query.calendarIds) {
      const entry = parsed.calendars[id];
      if (entry === undefined) continue;
      if (entry.errors !== undefined && entry.errors.length > 0) {
        throw new CalendarProviderError(
          'http_error',
          `freeBusy reported errors for a calendar: ${entry.errors.map((e) => e.reason).join(',')}`,
        );
      }
      result.set(
        id,
        entry.busy.map((b) => ({ start: new Date(b.start), end: new Date(b.end) })),
      );
    }
    return result;
  }

  async createEvent(
    accessToken: string,
    calendarId: string,
    event: CalendarEventInput,
    signal?: AbortSignal,
  ): Promise<{ eventId: string }> {
    const json = await this.apiRequest(
      accessToken,
      'POST',
      `/calendars/${encodeURIComponent(calendarId)}/events`,
      toGoogleEvent(event),
      signal,
    );
    return { eventId: this.validate(EventSchema, json, 'events.insert').id };
  }

  async updateEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    event: CalendarEventInput,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.apiRequest(
      accessToken,
      'PATCH',
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      toGoogleEvent(event),
      signal,
    );
  }

  async deleteEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.apiRequest(
      accessToken,
      'DELETE',
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      undefined,
      signal,
      { tolerateStatuses: [404, 410] },
    );
  }

  // ---------------------------------------------------------------------------

  private async tokenRequest(
    params: Record<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<OAuthTokens> {
    const response = await this.send(
      TOKEN_URL,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          ...params,
          client_id: this.options.clientId,
          client_secret: this.options.clientSecret,
        }).toString(),
      },
      signal,
    );
    const json = await this.readJson(response);
    if (!response.ok) {
      const err = TokenErrorSchema.safeParse(json);
      if (response.status === 400 && err.success && err.data.error === 'invalid_grant') {
        throw new CalendarProviderError('invalid_grant', 'Google rejected the grant', {
          httpStatus: response.status,
        });
      }
      throw new CalendarProviderError(
        'http_error',
        `Google token endpoint responded with HTTP ${String(response.status)}`,
        { httpStatus: response.status },
      );
    }
    const parsed = this.validate(TokenResponseSchema, json, 'token');
    return {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? null,
      expiresAt: new Date(this.now().getTime() + parsed.expires_in * 1000),
      scope: parsed.scope ?? null,
    };
  }

  private async apiRequest(
    accessToken: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
    options: { tolerateStatuses?: readonly number[] } = {},
  ): Promise<unknown> {
    const response = await this.send(
      `${API_BASE}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
      signal,
    );
    if (options.tolerateStatuses?.includes(response.status) === true) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      // Drain without logging: Google error bodies can echo request data.
      await response.body?.cancel();
      throw new CalendarProviderError(
        response.status === 401 ? 'unauthorized' : 'http_error',
        `Google Calendar ${method} responded with HTTP ${String(response.status)}`,
        { httpStatus: response.status },
      );
    }
    if (response.status === 204) return null;
    return this.readJson(response);
  }

  private async send(
    url: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    try {
      return await this.fetchFn(url, { ...init, signal: combined });
    } catch (err: unknown) {
      if (timeout.aborted) {
        throw new CalendarProviderError(
          'timeout',
          `Google request timed out after ${String(this.timeoutMs)}ms`,
          { cause: err },
        );
      }
      throw new CalendarProviderError('network', 'Google request failed', { cause: err });
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (err: unknown) {
      throw new CalendarProviderError('invalid_response', 'Google returned a non-JSON body', {
        cause: err,
        httpStatus: response.status,
      });
    }
  }

  private validate<T extends z.ZodType>(schema: T, json: unknown, label: string): z.infer<T> {
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new CalendarProviderError(
        'invalid_response',
        `Google ${label} response failed schema validation`,
        { cause: parsed.error },
      );
    }
    return parsed.data;
  }
}

function toGoogleEvent(event: CalendarEventInput) {
  return {
    summary: event.summary,
    description: event.description,
    start: { dateTime: event.startAt.toISOString(), timeZone: event.timezone },
    end: { dateTime: event.endAt.toISOString(), timeZone: event.timezone },
  };
}
