import { z } from 'zod';

export const CalendarProviderModeSchema = z.enum(['google', 'mock']);
export type CalendarProviderMode = z.infer<typeof CalendarProviderModeSchema>;

export const ConnectionStatusSchema = z.enum([
  'DISCONNECTED',
  'CONNECTED',
  'TOKEN_EXPIRED',
  'ERROR',
  'REVOKED',
]);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

export const GoogleCalendarStatusSchema = z.object({
  connected: z.boolean(),
  mode: CalendarProviderModeSchema,
  status: ConnectionStatusSchema,
  calendarId: z.string().nullable(),
  calendarsCount: z.number().int(),
  lastSyncAt: z.string().nullable(),
  /** Start of the current auth incident (TOKEN_EXPIRED / REVOKED), else null. */
  authFailedAt: z.string().nullable(),
});
export type GoogleCalendarStatus = z.infer<typeof GoogleCalendarStatusSchema>;

export const ConnectUrlResponseSchema = z.object({ url: z.string().min(1) });
export type ConnectUrlResponse = z.infer<typeof ConnectUrlResponseSchema>;

export const CalendarListEntrySchema = z.object({
  id: z.string(),
  summary: z.string(),
  primary: z.boolean(),
});
export type CalendarListEntry = z.infer<typeof CalendarListEntrySchema>;

export const CalendarListResponseSchema = z.object({
  items: z.array(CalendarListEntrySchema),
  selectedCalendarId: z.string().nullable(),
});
export type CalendarListResponse = z.infer<typeof CalendarListResponseSchema>;

export const SelectCalendarRequestSchema = z.object({
  calendarId: z.string().trim().min(1).max(255),
});
export type SelectCalendarRequest = z.infer<typeof SelectCalendarRequestSchema>;

/** Query of the OAuth redirect (`?state=…&code=…` or `?error=…`). */
export const OAuthCallbackQuerySchema = z.object({
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().max(200).optional(),
});
export type OAuthCallbackQuery = z.infer<typeof OAuthCallbackQuerySchema>;

/** Values of `/bookings?calendar=…` after the OAuth redirect. */
export const CalendarRedirectResultSchema = z.enum(['connected', 'error']);
export type CalendarRedirectResult = z.infer<typeof CalendarRedirectResultSchema>;
