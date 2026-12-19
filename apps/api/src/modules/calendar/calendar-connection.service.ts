import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type CalendarListResponse,
  type GoogleCalendarStatus,
  GoogleCalendarStatusSchema,
  type CalendarEventLite,
} from '@stratosfera/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import { type TokenCipher, TokenDecryptionError } from '../../lib/token-crypto';
import { calendarDisconnectedEmail } from '../notifications/email-messages';
import type { EmailProvider } from '../notifications/email-provider';
import { loadManagerNotice } from '../notifications/manager-recipients';
import { writeAudit } from '../shared/audit';
import {
  type CalendarProvider,
  CalendarProviderError,
  type OAuthTokens,
  type ProviderCalendar,
} from './calendar-provider';

type Tx = Prisma.TransactionClient;

/** Refresh when the access token expires within this window. */
export const TOKEN_REFRESH_SKEW_MS = 60_000;
export const DEFAULT_CALENDAR_ID = 'primary';

/** Plaintext shape of `channel_connections.encrypted_credentials` (AES-256-GCM). */
const StoredCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).nullable(),
  expiresAt: z.iso.datetime(),
  scope: z.string().nullable(),
});
type StoredCredentials = z.infer<typeof StoredCredentialsSchema>;

const ConnectionMetadataSchema = z.object({
  calendarId: z.string().min(1).nullable().default(null),
  calendarsCount: z.number().int().min(0).default(0),
});
type ConnectionMetadata = z.infer<typeof ConnectionMetadataSchema>;

export interface ActiveConnection {
  id: string;
  calendarId: string;
}

export interface CalendarConnectionServiceDeps {
  provider: CalendarProvider;
  cipher: TokenCipher;
  logger: Logger;
  now: () => Date;
  /** OWNER / ADMIN "calendar disconnected" alert (once per incident). */
  emailProvider?: EmailProvider;
  /** Dashboard origin for the reconnect link in the alert. */
  webOrigin?: string;
}

export type CalendarAuthFailureStatus = 'REVOKED' | 'TOKEN_EXPIRED';

const EXPIRED_MESSAGE = 'Google Calendar access expired. Please reconnect it.';
const REVOKED_MESSAGE = 'Google Calendar access was revoked. Please reconnect it.';

interface Actor {
  tenantId: string;
  userId: string;
}

async function findConnection(tx: Tx, tenantId: string) {
  return tx.channelConnection.findFirst({
    where: { tenantId, type: 'GOOGLE_CALENDAR' },
    orderBy: { updatedAt: 'desc' },
  });
}

function parseMetadata(value: unknown): ConnectionMetadata {
  return ConnectionMetadataSchema.parse(value ?? {});
}

function isUnauthorized(err: unknown): boolean {
  return err instanceof CalendarProviderError && err.kind === 'unauthorized';
}

function notConnected(): AppError {
  return new AppError('CONFLICT', 'Google Calendar is not connected');
}

export function createCalendarConnectionService(deps: CalendarConnectionServiceDeps) {
  const { provider, cipher, logger, now } = deps;
  /** One in-flight refresh per tenant: concurrent callers share the same promise. */
  const inflightRefreshes = new Map<string, Promise<string>>();

  function encryptCredentials(tokens: OAuthTokens, previousRefresh: string | null): string {
    const stored: StoredCredentials = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? previousRefresh,
      expiresAt: tokens.expiresAt.toISOString(),
      scope: tokens.scope,
    };
    return cipher.encrypt(JSON.stringify(stored));
  }

  function decryptCredentials(payload: string): StoredCredentials {
    const json: unknown = JSON.parse(cipher.decrypt(payload));
    return StoredCredentialsSchema.parse(json);
  }

  /**
   * Google usually omits `refresh_token` on re-consent: keep the stored one.
   * Unreadable credentials (rotated key, corrupt blob) are discarded loudly,
   * never fatal — the fresh tokens are still saved.
   */
  function previousRefreshToken(tenantId: string, encrypted: string | null): string | null {
    if (encrypted === null) return null;
    try {
      return decryptCredentials(encrypted).refreshToken;
    } catch (err: unknown) {
      if (
        err instanceof TokenDecryptionError ||
        err instanceof SyntaxError ||
        err instanceof z.ZodError
      ) {
        logger.warn(
          { tenantId, errName: err.name },
          'stored google credentials unreadable; discarding previous refresh token',
        );
        return null;
      }
      throw err;
    }
  }

  /**
   * Auth incident: secrets wiped, non-secret metadata (calendarId, counts) kept
   * for the UI, the AI falls back to Safe Lead-Capture (no CONNECTED row). The
   * alert is claimed atomically (`disconnect_alert_sent_at IS NULL`) so retries,
   * concurrent callers and later failures never email twice per incident.
   */
  async function markAuthFailure(
    tenantId: string,
    connectionId: string,
    status: CalendarAuthFailureStatus,
  ): Promise<void> {
    const correlationId = `calendar-auth-${randomUUID()}`;
    const at = now();
    const claimed = await withTenantContext(tenantId, async (tx) => {
      const marked = await tx.channelConnection.updateMany({
        where: { id: connectionId, status: 'CONNECTED' },
        data: { status, encryptedCredentials: null, authFailedAt: at },
      });
      if (marked.count === 1) {
        await writeAudit(tx, {
          tenantId,
          actorUserId: null,
          action: 'calendar.auth_failed',
          resourceType: 'channel_connection',
          resourceId: connectionId,
          metadata: { status },
          correlationId,
        });
      }
      const claim = await tx.channelConnection.updateMany({
        where: { id: connectionId, disconnectAlertSentAt: null, status },
        data: { disconnectAlertSentAt: at },
      });
      if (claim.count !== 1) return null;
      const row = await tx.channelConnection.findUniqueOrThrow({
        where: { id: connectionId },
        select: { authFailedAt: true },
      });
      return { notice: await loadManagerNotice(tx, tenantId), incidentAt: row.authFailedAt ?? at };
    });
    logger.warn({ tenantId, connectionId, status, correlationId }, 'google calendar auth failed');
    if (claimed !== null) {
      await sendDisconnectAlert(tenantId, connectionId, status, claimed, correlationId);
    }
  }

  /** Best-effort, strictly outside any TX, never throws (the banner still shows). */
  async function sendDisconnectAlert(
    tenantId: string,
    connectionId: string,
    status: CalendarAuthFailureStatus,
    claimed: { notice: Awaited<ReturnType<typeof loadManagerNotice>>; incidentAt: Date },
    correlationId: string,
  ): Promise<void> {
    const { emailProvider, webOrigin } = deps;
    if (emailProvider === undefined || webOrigin === undefined) return;
    const { notice, incidentAt } = claimed;
    const email = calendarDisconnectedEmail(notice.locale, {
      businessName: notice.businessName,
      reason: status,
      reconnectUrl: new URL('/bookings?calendar=reconnect', webOrigin).toString(),
    });
    // One Resend request per recipient → one idempotency key per recipient.
    const results = await Promise.allSettled(
      notice.recipients.map((r) =>
        emailProvider.send({
          to: r.email,
          ...email,
          idempotencyKey: `calendar-alert-${connectionId}-${String(incidentAt.getTime())}-${r.userId}`,
        }),
      ),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    logger[failed > 0 ? 'warn' : 'info'](
      { tenantId, connectionId, failed, total: results.length, correlationId },
      'calendar disconnect alert',
    );
  }

  function isFresh(credentials: StoredCredentials): boolean {
    return Date.parse(credentials.expiresAt) - now().getTime() > TOKEN_REFRESH_SKEW_MS;
  }

  /**
   * Single-flight body. Re-reads the row first: a caller holding a stale
   * snapshot may arrive after another caller already refreshed and cleared
   * the in-flight entry, so the stored token can already be fresh again.
   */
  async function refresh(tenantId: string, connectionId: string, force: boolean): Promise<string> {
    const row = await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.findUnique({ where: { id: connectionId } }),
    );
    if (row?.status === 'REVOKED') throw new AppError('CONFLICT', REVOKED_MESSAGE);
    if (row?.status === 'TOKEN_EXPIRED') throw new AppError('CONFLICT', EXPIRED_MESSAGE);
    if (row?.status !== 'CONNECTED' || row.encryptedCredentials === null) throw notConnected();
    const credentials = decryptCredentials(row.encryptedCredentials);
    if (!force && isFresh(credentials)) return credentials.accessToken;

    if (credentials.refreshToken === null) {
      await markAuthFailure(tenantId, connectionId, 'TOKEN_EXPIRED');
      throw new AppError('CONFLICT', EXPIRED_MESSAGE);
    }
    let tokens: OAuthTokens;
    try {
      // HTTP call strictly outside any DB transaction.
      tokens = await provider.refreshAccessToken(credentials.refreshToken);
    } catch (err: unknown) {
      if (err instanceof CalendarProviderError && err.kind === 'invalid_grant') {
        await markAuthFailure(tenantId, connectionId, 'REVOKED');
        throw new AppError('CONFLICT', REVOKED_MESSAGE, { cause: err });
      }
      throw err;
    }
    await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.update({
        where: { id: connectionId },
        data: { encryptedCredentials: encryptCredentials(tokens, credentials.refreshToken) },
      }),
    );
    return tokens.accessToken;
  }

  function refreshOnce(tenantId: string, connectionId: string, force = false): Promise<string> {
    const existing = inflightRefreshes.get(tenantId);
    if (existing !== undefined) return existing;
    const pending = refresh(tenantId, connectionId, force).finally(() => {
      inflightRefreshes.delete(tenantId);
    });
    inflightRefreshes.set(tenantId, pending);
    return pending;
  }

  /** Short TX: the CONNECTED Google connection of a tenant, or null. */
  async function getActiveConnection(tenantId: string): Promise<ActiveConnection | null> {
    const row = await withTenantContext(tenantId, (tx) => findConnection(tx, tenantId));
    if (row?.status !== 'CONNECTED' || row.encryptedCredentials === null) return null;
    return {
      id: row.id,
      calendarId: parseMetadata(row.metadata).calendarId ?? DEFAULT_CALENDAR_ID,
    };
  }

  /**
   * Runs `fn` with a non-expired access token, refreshing first (outside any
   * TX, deduplicated per tenant) when it is about to expire.
   */
  async function withValidGoogleAccessToken<T>(
    tenantId: string,
    fn: (accessToken: string, connection: ActiveConnection) => Promise<T>,
  ): Promise<T> {
    const row = await withTenantContext(tenantId, (tx) => findConnection(tx, tenantId));
    if (row?.status !== 'CONNECTED' || row.encryptedCredentials === null) throw notConnected();
    const connection: ActiveConnection = {
      id: row.id,
      calendarId: parseMetadata(row.metadata).calendarId ?? DEFAULT_CALENDAR_ID,
    };
    const credentials = decryptCredentials(row.encryptedCredentials);
    const accessToken = isFresh(credentials)
      ? credentials.accessToken
      : await refreshOnce(tenantId, row.id);
    try {
      return await fn(accessToken, connection);
    } catch (err: unknown) {
      if (!isUnauthorized(err)) throw err;
    }
    // 401 on a "fresh" token: force ONE refresh and retry once. A refresh
    // `invalid_grant` marks REVOKED inside `refresh`; a second 401 means the
    // grant is unusable → TOKEN_EXPIRED. Both alert once and switch the AI to
    // Safe Lead-Capture.
    const retried = await refreshOnce(tenantId, row.id, true);
    try {
      return await fn(retried, connection);
    } catch (err: unknown) {
      if (!isUnauthorized(err)) throw err;
      await markAuthFailure(tenantId, row.id, 'TOKEN_EXPIRED');
      throw new AppError('CONFLICT', EXPIRED_MESSAGE, { cause: err });
    }
  }

  return {
    getActiveConnection,
    withValidGoogleAccessToken,

    async getStatus(tenantId: string): Promise<GoogleCalendarStatus> {
      const row = await withTenantContext(tenantId, (tx) => findConnection(tx, tenantId));
      const metadata = row === null ? null : parseMetadata(row.metadata);
      return GoogleCalendarStatusSchema.parse({
        connected: row?.status === 'CONNECTED',
        mode: provider.mode,
        status: row?.status ?? 'DISCONNECTED',
        calendarId:
          row?.status === 'CONNECTED' ? (metadata?.calendarId ?? DEFAULT_CALENDAR_ID) : null,
        calendarsCount: metadata?.calendarsCount ?? 0,
        lastSyncAt: row?.lastSyncedAt?.toISOString() ?? null,
        authFailedAt:
          row?.status === 'TOKEN_EXPIRED' || row?.status === 'REVOKED'
            ? (row.authFailedAt?.toISOString() ?? null)
            : null,
      });
    },

    /**
     * Persists freshly exchanged tokens (encrypted) for the tenant. Caller has
     * already exchanged the code and listed calendars outside any TX.
     */
    async saveConnection(
      actor: Actor,
      tokens: OAuthTokens,
      calendars: readonly ProviderCalendar[] | null,
      correlationId: string,
    ): Promise<void> {
      await withTenantContext(actor.tenantId, async (tx) => {
        const existing = await findConnection(tx, actor.tenantId);
        const previousMeta = existing === null ? null : parseMetadata(existing.metadata);
        const primary = calendars?.find((c) => c.primary)?.id ?? DEFAULT_CALENDAR_ID;
        const metadata: ConnectionMetadata = {
          calendarId: previousMeta?.calendarId ?? primary,
          calendarsCount: calendars?.length ?? previousMeta?.calendarsCount ?? 0,
        };
        const encryptedCredentials = encryptCredentials(
          tokens,
          previousRefreshToken(actor.tenantId, existing?.encryptedCredentials ?? null),
        );
        const row = await tx.channelConnection.upsert({
          where: {
            // One Google Calendar connection per tenant; no Google email (PII) stored.
            type_externalAccountId: { type: 'GOOGLE_CALENDAR', externalAccountId: actor.tenantId },
          },
          create: {
            tenantId: actor.tenantId,
            type: 'GOOGLE_CALENDAR',
            externalAccountId: actor.tenantId,
            displayName: 'Google Calendar',
            status: 'CONNECTED',
            encryptedCredentials,
            encryptionKeyVersion: 1,
            metadata,
            lastSyncedAt: now(),
          },
          update: {
            status: 'CONNECTED',
            encryptedCredentials,
            encryptionKeyVersion: 1,
            metadata,
            lastSyncedAt: now(),
            // Reconnect ends the incident: the next failure alerts again.
            disconnectAlertSentAt: null,
            authFailedAt: null,
          },
        });
        await writeAudit(tx, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'calendar.connected',
          resourceType: 'channel_connection',
          resourceId: row.id,
          metadata: { provider: provider.mode, calendarsCount: metadata.calendarsCount },
          correlationId,
        });
      });
    },

    async listCalendars(tenantId: string): Promise<CalendarListResponse> {
      const { items, selected, connectionId } = await withValidGoogleAccessToken(
        tenantId,
        async (token, connection) => ({
          items: await provider.listCalendars(token),
          selected: connection.calendarId,
          connectionId: connection.id,
        }),
      );
      await withTenantContext(tenantId, async (tx) => {
        const row = await tx.channelConnection.findUniqueOrThrow({ where: { id: connectionId } });
        await tx.channelConnection.update({
          where: { id: connectionId },
          data: {
            metadata: { ...parseMetadata(row.metadata), calendarsCount: items.length },
            lastSyncedAt: now(),
          },
        });
      });
      return { items, selectedCalendarId: selected };
    },

    async selectCalendar(actor: Actor, calendarId: string, correlationId: string): Promise<void> {
      const calendars = await withValidGoogleAccessToken(actor.tenantId, (token) =>
        provider.listCalendars(token),
      );
      if (!calendars.some((c) => c.id === calendarId)) {
        throw new AppError('VALIDATION_ERROR', 'Unknown calendar', {
          fieldErrors: { calendarId: ['Choose one of your writable calendars'] },
        });
      }
      await withTenantContext(actor.tenantId, async (tx) => {
        const row = await findConnection(tx, actor.tenantId);
        if (row?.status !== 'CONNECTED') throw notConnected();
        await tx.channelConnection.update({
          where: { id: row.id },
          data: {
            metadata: { calendarId, calendarsCount: calendars.length },
            lastSyncedAt: now(),
          },
        });
        await writeAudit(tx, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'calendar.selected',
          resourceType: 'channel_connection',
          resourceId: row.id,
          correlationId,
        });
      });
    },

    async disconnect(actor: Actor, correlationId: string): Promise<void> {
      await withTenantContext(actor.tenantId, async (tx) => {
        const row = await findConnection(tx, actor.tenantId);
        if (row === null) throw notConnected();
        await tx.channelConnection.update({
          where: { id: row.id },
          data: {
            status: 'DISCONNECTED',
            encryptedCredentials: null,
            metadata: { calendarId: null, calendarsCount: 0 },
          },
        });
        await writeAudit(tx, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'calendar.disconnected',
          resourceType: 'channel_connection',
          resourceId: row.id,
          correlationId,
        });
      });
    },

    /**
     * Events per calendar id (`events.list`, one request chain per distinct
     * calendar, run in parallel; HTTP strictly outside any TX). Returns null
     * when the tenant has no active connection.
     */
    async listEventsByCalendar(
      tenantId: string,
      query: { calendarIds: readonly string[]; timeMin: Date; timeMax: Date; timezone: string },
    ): Promise<Map<string, CalendarEventLite[]> | null> {
      const active = await getActiveConnection(tenantId);
      if (active === null) return null;
      const calendarIds = [...new Set(query.calendarIds)];
      return withValidGoogleAccessToken(tenantId, async (token) => {
        const lists = await Promise.all(
          calendarIds.map((calendarId) =>
            provider.listEvents(token, {
              calendarId,
              timeMin: query.timeMin,
              timeMax: query.timeMax,
              timezone: query.timezone,
            }),
          ),
        );
        return new Map(calendarIds.map((id, i) => [id, lists[i] ?? []]));
      });
    },
  };
}

export type CalendarConnectionService = ReturnType<typeof createCalendarConnectionService>;
