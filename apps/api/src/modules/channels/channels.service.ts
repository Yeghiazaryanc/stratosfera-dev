import { createHash } from 'node:crypto';
import { isUniqueViolationOnModel, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type ChannelStatusItem,
  type ChannelsResponse,
  type ConnectInstagramRequest,
  type ConnectWhatsAppRequest,
  type MetaChannelType,
  type SimulateMetaRequest,
  type SimulateMetaResponse,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { TokenCipher } from '../../lib/token-crypto';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import type { InboxEventPublisher } from '../inbox/inbox-events';
import { encryptMetaCredentials, parseMetaMetadata } from '../meta/meta-credentials';
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from '../meta/meta-provider';
import { signMetaPayload } from '../meta/meta-signature';
import type { MetaWebhookIngestor } from '../meta/meta-webhook';
import { writeAudit } from '../shared/audit';
import { buildSimulationPayloads } from './meta-simulator';

interface Actor {
  tenantId: string;
  userId: string;
}

export interface ChannelsServiceDeps {
  metaProvider: MetaProvider;
  cipher: TokenCipher;
  calendarService: CalendarConnectionService;
  publisher: InboxEventPublisher;
  /** Same signed pipeline as Meta's webhook (simulator). */
  ingestor: MetaWebhookIngestor;
  webhookSecret: string;
  embeddedSignup: { appId: string; configId: string; graphApiVersion: string } | null;
  logger: Logger;
  now: () => Date;
}

interface ResolvedMetaAccount {
  accountId: string;
  accessToken: string;
  expiresAt: Date | null;
  displayName: string | null;
  wabaId: string | null;
  coexistence: boolean;
  method: string;
}

/** Deterministic numeric pseudo-ids for demo connections (unique per tenant). */
function demoId(tenantId: string, salt: string, prefix: string): string {
  const digest = createHash('sha256').update(`${salt}:${tenantId}`).digest('hex');
  const digits = (BigInt(`0x${digest.slice(0, 15)}`) % 10n ** 14n).toString().padStart(14, '0');
  return `${prefix}${digits}`;
}

function metaFailure(err: MetaProviderError, what: string): AppError {
  if (err.kind === 'auth' || err.kind === 'invalid_request') {
    return new AppError(
      'VALIDATION_ERROR',
      `Meta rejected the ${what}. Check the credentials and permissions.`,
      {
        cause: err,
      },
    );
  }
  return new AppError('SERVICE_UNAVAILABLE', 'Meta is not reachable right now. Please retry.', {
    cause: err,
  });
}

async function callMeta<T>(fn: () => Promise<T>, what: string): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof MetaProviderError) throw metaFailure(err, what);
    throw err;
  }
}

/** `(type, external_account_id)` is the only non-PK unique on channel_connections. */
function isConnectionConflict(err: unknown): boolean {
  return isUniqueViolationOnModel(err, 'ChannelConnection');
}

export function createChannelsService(deps: ChannelsServiceDeps) {
  const { metaProvider, cipher, logger, now } = deps;

  function toStatusItem(
    type: MetaChannelType,
    row: {
      status: ChannelStatusItem['status'];
      displayName: string | null;
      externalAccountId: string;
      metadata: unknown;
      lastSyncedAt: Date | null;
    } | null,
  ): ChannelStatusItem {
    const meta = parseMetaMetadata(row?.metadata);
    const live = row?.status === 'CONNECTED' ? row : null;
    const connected = live !== null;
    return {
      type,
      connected,
      status: row?.status ?? 'DISCONNECTED',
      displayName: live?.displayName ?? null,
      externalAccountId: live?.externalAccountId ?? null,
      wabaId: connected && type === 'WHATSAPP' ? meta.wabaId : null,
      coexistenceEnabled: connected && type === 'WHATSAPP' && meta.coexistence,
      mode: metaProvider.mode,
      lastSyncAt: row?.lastSyncedAt?.toISOString() ?? null,
    };
  }

  async function statusOf(tenantId: string, type: MetaChannelType): Promise<ChannelStatusItem> {
    const rows = await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.findMany({
        where: { type },
        orderBy: { updatedAt: 'desc' },
        select: {
          status: true,
          displayName: true,
          externalAccountId: true,
          metadata: true,
          lastSyncedAt: true,
        },
      }),
    );
    return toStatusItem(type, rows.find((r) => r.status === 'CONNECTED') ?? rows[0] ?? null);
  }

  /**
   * Upsert keyed on the globally unique `(type, external_account_id)` inside
   * the tenant's RLS context: a row this tenant owns (even DISCONNECTED) is
   * reactivated; a row owned by another tenant is invisible, so the insert hits
   * the unique constraint → 409.
   */
  async function saveConnection(
    actor: Actor,
    type: MetaChannelType,
    account: ResolvedMetaAccount,
    correlationId: string,
  ): Promise<ChannelStatusItem> {
    const encrypted = encryptMetaCredentials(cipher, {
      accessToken: account.accessToken,
      expiresAt: account.expiresAt?.toISOString() ?? null,
    });
    const metadata = {
      wabaId: account.wabaId,
      coexistence: account.coexistence,
      displayPhoneNumber: type === 'WHATSAPP' ? account.displayName : null,
    };
    try {
      await withTenantContext(actor.tenantId, async (tx) => {
        // One active account per channel type: retire the previous one.
        await tx.channelConnection.updateMany({
          where: { type, status: 'CONNECTED', externalAccountId: { not: account.accountId } },
          data: { status: 'DISCONNECTED', encryptedCredentials: null },
        });
        const existing = await tx.channelConnection.findFirst({
          where: { type, externalAccountId: account.accountId },
          select: { id: true },
        });
        const data = {
          status: 'CONNECTED' as const,
          displayName: account.displayName,
          encryptedCredentials: encrypted,
          metadata,
          lastSyncedAt: now(),
        };
        const row =
          existing === null
            ? await tx.channelConnection.create({
                data: {
                  tenantId: actor.tenantId,
                  type,
                  externalAccountId: account.accountId,
                  ...data,
                },
                select: { id: true },
              })
            : await tx.channelConnection.update({
                where: { id: existing.id },
                data,
                select: { id: true },
              });
        await writeAudit(tx, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'channel.connected',
          resourceType: 'channel_connection',
          resourceId: row.id,
          metadata: {
            channel: type,
            method: account.method,
            coexistence: account.coexistence,
            reconnected: existing !== null,
          },
          correlationId,
        });
      });
    } catch (err: unknown) {
      if (isConnectionConflict(err)) {
        throw new AppError('CONFLICT', 'This account is already connected to another workspace.', {
          cause: err,
        });
      }
      throw err;
    }
    logger.info(
      { tenantId: actor.tenantId, channel: type, method: account.method, correlationId },
      'channel connected',
    );
    await deps.publisher.publish(actor.tenantId, 'channels.updated', null);
    return statusOf(actor.tenantId, type);
  }

  function requireMock(method: string): void {
    if (metaProvider.mode !== 'mock') {
      throw new AppError(
        'VALIDATION_ERROR',
        `The ${method} connect method is only available in demo mode.`,
        {
          fieldErrors: { method: ['Not available'] },
        },
      );
    }
  }

  return {
    async list(tenantId: string): Promise<ChannelsResponse> {
      const whatsapp = await statusOf(tenantId, 'WHATSAPP');
      const instagram = await statusOf(tenantId, 'INSTAGRAM');
      const calendar = await deps.calendarService.getStatus(tenantId);
      return {
        metaMode: metaProvider.mode,
        items: [
          whatsapp,
          instagram,
          {
            type: 'GOOGLE_CALENDAR',
            connected: calendar.connected,
            status: calendar.status,
            displayName: calendar.calendarId,
            externalAccountId: null,
            wabaId: null,
            coexistenceEnabled: false,
            mode: calendar.mode,
            lastSyncAt: calendar.lastSyncAt,
          },
        ],
        embeddedSignupConfig: deps.embeddedSignup,
      };
    },

    async connectWhatsApp(
      actor: Actor,
      body: ConnectWhatsAppRequest,
      correlationId: string,
    ): Promise<ChannelStatusItem> {
      let account: ResolvedMetaAccount;
      if (body.method === 'mock') {
        requireMock('mock');
        const phoneNumberId = demoId(actor.tenantId, 'wa-phone', '9');
        account = {
          accountId: phoneNumberId,
          accessToken: `mock-wa-token-${demoId(actor.tenantId, 'wa-token', '1')}`,
          expiresAt: null,
          displayName: `+374 99 ${phoneNumberId.slice(-6)}`,
          wabaId: demoId(actor.tenantId, 'wa-waba', '8'),
          coexistence: body.coexistence,
          method: 'mock',
        };
      } else if (body.method === 'manual') {
        account = {
          accountId: body.phoneNumberId,
          accessToken: body.accessToken,
          expiresAt: null,
          displayName: body.displayName ?? null,
          wabaId: body.wabaId,
          coexistence: body.coexistence,
          method: 'manual',
        };
      } else {
        // Embedded Signup: code exchange strictly outside any TX.
        const exchanged = await callMeta(
          () =>
            metaProvider.exchangeEmbeddedSignupCode(
              {
                code: body.code,
                ...(body.wabaId !== undefined && { wabaId: body.wabaId }),
                ...(body.phoneNumberId !== undefined && { phoneNumberId: body.phoneNumberId }),
              },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS * 2),
            ),
          'signup code',
        );
        const phoneNumberId = exchanged.phoneNumberId ?? body.phoneNumberId;
        const wabaId = exchanged.wabaId ?? body.wabaId;
        if (phoneNumberId === undefined || wabaId === undefined) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Embedded Signup did not return the WhatsApp number.',
            {
              fieldErrors: { phoneNumberId: ['Missing from the signup session'] },
            },
          );
        }
        account = {
          accountId: phoneNumberId,
          accessToken: exchanged.accessToken,
          expiresAt: exchanged.expiresAt,
          displayName: exchanged.displayPhoneNumber ?? exchanged.displayName ?? null,
          wabaId,
          coexistence: body.coexistence,
          method: 'embedded_signup',
        };
      }
      if (account.wabaId !== null) {
        const { wabaId } = account;
        await callMeta(
          () =>
            metaProvider.subscribeWabaWebhooks(
              { wabaId, accessToken: account.accessToken },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
            ),
          'webhook subscription',
        );
      }
      return saveConnection(actor, 'WHATSAPP', account, correlationId);
    },

    async connectInstagram(
      actor: Actor,
      body: ConnectInstagramRequest,
      correlationId: string,
    ): Promise<ChannelStatusItem> {
      let account: ResolvedMetaAccount;
      if (body.method === 'mock') {
        requireMock('mock');
        account = {
          accountId: demoId(actor.tenantId, 'ig-account', '7'),
          accessToken: `mock-ig-token-${demoId(actor.tenantId, 'ig-token', '1')}`,
          expiresAt: null,
          displayName: 'demo.business',
          wabaId: null,
          coexistence: false,
          method: 'mock',
        };
      } else if (body.method === 'manual') {
        account = {
          accountId: body.igAccountId,
          accessToken: body.accessToken,
          expiresAt: null,
          displayName: body.displayName ?? null,
          wabaId: null,
          coexistence: false,
          method: 'manual',
        };
      } else {
        const exchanged = await callMeta(
          () =>
            metaProvider.exchangeEmbeddedSignupCode(
              {
                code: body.code,
                ...(body.redirectUri !== undefined && { redirectUri: body.redirectUri }),
              },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
            ),
          'authorization code',
        );
        const ig = await callMeta(
          () =>
            metaProvider.resolveInstagramAccount(
              exchanged.accessToken,
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS * 2),
            ),
          'Instagram account',
        );
        account = {
          accountId: ig.igAccountId,
          accessToken: ig.accessToken,
          expiresAt: null,
          displayName: ig.displayName,
          wabaId: null,
          coexistence: false,
          method: 'oauth',
        };
      }
      return saveConnection(actor, 'INSTAGRAM', account, correlationId);
    },

    async disconnect(actor: Actor, type: MetaChannelType, correlationId: string): Promise<void> {
      await withTenantContext(actor.tenantId, async (tx) => {
        const rows = await tx.channelConnection.findMany({
          where: { type, status: { not: 'DISCONNECTED' } },
          select: { id: true },
        });
        if (rows.length === 0) throw new AppError('NOT_FOUND', 'Channel is not connected');
        await tx.channelConnection.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { status: 'DISCONNECTED', encryptedCredentials: null },
        });
        for (const row of rows) {
          await writeAudit(tx, {
            tenantId: actor.tenantId,
            actorUserId: actor.userId,
            action: 'channel.disconnected',
            resourceType: 'channel_connection',
            resourceId: row.id,
            metadata: { channel: type },
            correlationId,
          });
        }
      });
      await deps.publisher.publish(actor.tenantId, 'channels.updated', null);
    },

    /** Demo only: signs Meta-shaped payloads and runs them through the real ingestion. */
    async simulate(
      actor: Actor,
      body: SimulateMetaRequest,
      correlationId: string,
    ): Promise<SimulateMetaResponse> {
      if (metaProvider.mode !== 'mock') throw new AppError('NOT_FOUND', 'Not found');
      const accounts = await withTenantContext(actor.tenantId, (tx) =>
        tx.channelConnection.findMany({
          where: { status: 'CONNECTED', type: { in: ['WHATSAPP', 'INSTAGRAM'] } },
          orderBy: { updatedAt: 'desc' },
          select: { type: true, externalAccountId: true },
        }),
      );
      const payloads = buildSimulationPayloads(body, {
        whatsappAccountId: accounts.find((a) => a.type === 'WHATSAPP')?.externalAccountId ?? null,
        instagramAccountId: accounts.find((a) => a.type === 'INSTAGRAM')?.externalAccountId ?? null,
      });
      if (payloads === null) {
        throw new AppError(
          'CONFLICT',
          'Connect the channel (demo mode) before simulating messages.',
        );
      }
      let enqueued = 0;
      for (const payload of payloads) {
        const raw = Buffer.from(JSON.stringify(payload), 'utf8');
        const result = await deps.ingestor.ingest(
          raw,
          signMetaPayload(raw, deps.webhookSecret),
          correlationId,
        );
        if (result.status === 'accepted') enqueued += result.enqueued;
      }
      return { enqueued };
    },
  };
}

export type ChannelsService = ReturnType<typeof createChannelsService>;
