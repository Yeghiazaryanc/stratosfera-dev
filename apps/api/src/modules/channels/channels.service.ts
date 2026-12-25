import { createHash } from 'node:crypto';
import { type Prisma, isUniqueViolationOnModel, withTenantContext } from '@stratosfera/db';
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

function claimedElsewhere(cause: unknown): AppError {
  return new AppError('CONFLICT', 'This account is already connected to another workspace.', {
    cause,
  });
}

/** Prefix of `external_account_id` once a row gave up its account. Real Meta ids are numeric. */
const RELEASED_PREFIX = 'released:';

/**
 * This tenant's rows of one channel type that still hold an account. Locks the
 * tenant row first, so parallel connects and disconnects take turns, and reads
 * the claims only afterwards: locking the claims themselves would miss a row
 * inserted while waiting. `NO KEY UPDATE` does not block foreign-key checks.
 */
async function lockClaims(tx: Prisma.TransactionClient, tenantId: string, type: MetaChannelType) {
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  return tx.channelConnection.findMany({
    where: { tenantId, type, NOT: { externalAccountId: { startsWith: RELEASED_PREFIX } } },
    select: { id: true, externalAccountId: true },
  });
}

/**
 * Disconnects a row and gives up its claim on the Meta account, so the account's
 * owner can connect it to another workspace. The row stays, because
 * conversations reference it.
 */
async function retireConnection(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.channelConnection.update({
    where: { id },
    data: {
      status: 'DISCONNECTED',
      encryptedCredentials: null,
      externalAccountId: `${RELEASED_PREFIX}${id}`,
    },
  });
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

  async function ownsClaim(
    tx: Prisma.TransactionClient,
    tenantId: string,
    type: MetaChannelType,
    accountId: string,
  ): Promise<boolean> {
    const row = await tx.channelConnection.findFirst({
      where: { tenantId, type, externalAccountId: accountId },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * Claims the globally unique `(type, external_account_id)` before anything is
   * subscribed at Meta. Returns the id of the placeholder row it created, or
   * `null` when this tenant already holds the claim. Another tenant's row is
   * invisible under RLS, so the insert hits the unique constraint → 409.
   */
  async function reserveAccount(
    actor: Actor,
    type: MetaChannelType,
    accountId: string,
  ): Promise<string | null> {
    try {
      return await withTenantContext(actor.tenantId, async (tx) => {
        if (await ownsClaim(tx, actor.tenantId, type, accountId)) return null;
        const row = await tx.channelConnection.create({
          data: {
            tenantId: actor.tenantId,
            type,
            externalAccountId: accountId,
            status: 'DISCONNECTED',
          },
          select: { id: true },
        });
        return row.id;
      });
    } catch (err: unknown) {
      if (!isConnectionConflict(err)) throw err;
      // A parallel request of the SAME tenant (double click) is not a conflict.
      const own = await withTenantContext(actor.tenantId, (tx) =>
        ownsClaim(tx, actor.tenantId, type, accountId),
      );
      if (own) return null;
      throw claimedElsewhere(err);
    }
  }

  /** Drops an unused placeholder; a row a parallel request has connected is kept. */
  async function releaseReservation(
    actor: Actor,
    type: MetaChannelType,
    reservationId: string,
    correlationId: string,
  ): Promise<void> {
    try {
      await withTenantContext(actor.tenantId, async (tx) => {
        // Same lock as connect and disconnect: never delete a row they are about to
        // update. A row they already released is no longer a claim and stays.
        const claims = await lockClaims(tx, actor.tenantId, type);
        if (!claims.some((claim) => claim.id === reservationId)) return;
        await tx.channelConnection.deleteMany({
          where: {
            id: reservationId,
            tenantId: actor.tenantId,
            status: 'DISCONNECTED',
            encryptedCredentials: null,
          },
        });
      });
    } catch (err: unknown) {
      // The connect error matters more to the caller; the tenant can simply retry.
      logger.error(
        { err, tenantId: actor.tenantId, reservationId, correlationId },
        'channel reservation was not released',
      );
    }
  }

  /** Reserve → subscribe webhooks → connect. The caller has verified ownership. */
  async function connectAccount(
    actor: Actor,
    type: MetaChannelType,
    account: ResolvedMetaAccount,
    correlationId: string,
  ): Promise<ChannelStatusItem> {
    const reservationId = await reserveAccount(actor, type, account.accountId);
    try {
      if (account.wabaId !== null) {
        const { wabaId, accessToken } = account;
        await callMeta(
          () =>
            metaProvider.subscribeWabaWebhooks(
              { wabaId, accessToken },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
            ),
          'webhook subscription',
        );
      }
      await saveConnection(actor, type, account, reservationId === null, correlationId);
    } catch (err: unknown) {
      if (reservationId !== null) {
        await releaseReservation(actor, type, reservationId, correlationId);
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

  /**
   * Turns the reserved row into the live connection and retires the tenant's
   * previous account of this type, releasing its claim, in one transaction.
   */
  async function saveConnection(
    actor: Actor,
    type: MetaChannelType,
    account: ResolvedMetaAccount,
    reconnected: boolean,
    correlationId: string,
  ): Promise<void> {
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
        // One account per channel type: retire every other one, whatever its
        // status, but never the target row (the fresh reservation or a reconnect).
        const claims = await lockClaims(tx, actor.tenantId, type);
        const targetId = claims.find((c) => c.externalAccountId === account.accountId)?.id;
        for (const { id } of claims) {
          if (id !== targetId) await retireConnection(tx, id);
        }
        const data = {
          status: 'CONNECTED' as const,
          displayName: account.displayName,
          encryptedCredentials: encrypted,
          metadata,
          lastSyncedAt: now(),
        };
        // Normally an update of the reserved row. It is created here only if a
        // parallel request of this tenant removed the row in the meantime.
        const row = await tx.channelConnection.upsert({
          where: {
            type_externalAccountId: { type, externalAccountId: account.accountId },
            tenantId: actor.tenantId,
          },
          create: {
            tenantId: actor.tenantId,
            type,
            externalAccountId: account.accountId,
            ...data,
          },
          update: data,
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
            reconnected,
          },
          correlationId,
        });
      });
    } catch (err: unknown) {
      if (isConnectionConflict(err)) throw claimedElsewhere(err);
      throw err;
    }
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
      const { wabaId, accountId: phoneNumberId, accessToken } = account;
      if (body.method !== 'mock' && wabaId !== null) {
        // The ids come from the browser in both real methods: prove them first.
        await callMeta(
          () =>
            metaProvider.verifyWhatsAppNumber(
              { wabaId, phoneNumberId, accessToken },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
            ),
          'WhatsApp number',
        );
      }
      return connectAccount(actor, 'WHATSAPP', account, correlationId);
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
        await callMeta(
          () =>
            metaProvider.verifyInstagramAccount(
              {
                igAccountId: body.igAccountId,
                accessToken: body.accessToken,
                ...(body.pageId !== undefined && { pageId: body.pageId }),
              },
              AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
            ),
          'Instagram account',
        );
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
      return connectAccount(actor, 'INSTAGRAM', account, correlationId);
    },

    async disconnect(actor: Actor, type: MetaChannelType, correlationId: string): Promise<void> {
      await withTenantContext(actor.tenantId, async (tx) => {
        // Any row that still holds a claim, including ones disconnected before
        // claims were released.
        const rows = await lockClaims(tx, actor.tenantId, type);
        if (rows.length === 0) throw new AppError('NOT_FOUND', 'Channel is not connected');
        for (const row of rows) {
          await retireConnection(tx, row.id);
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
