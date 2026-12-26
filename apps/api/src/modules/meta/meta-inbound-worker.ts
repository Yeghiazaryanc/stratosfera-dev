import {
  type ResolvedChannelConnection,
  Prisma,
  isUniqueViolationOnModel,
  resolveChannelConnectionTenant,
  withTenantContext,
} from '@stratosfera/db';
import {
  type CustomerMessageEvent,
  type EchoEvent,
  META_INBOUND_QUEUE,
  type MetaChannelType,
  type MetaInboundJobPayload,
  MetaInboundJobPayloadSchema,
  SANDBOX_AUDIO_MAX_BYTES,
  SANDBOX_IMAGE_MAX_BYTES,
  isAfterHours,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import type { ObjectStorage } from '../../lib/storage/object-storage';
import type { TokenCipher } from '../../lib/token-crypto';
import { MEDIA_EXT_BY_MIME, sniffMediaType } from '../ai/media-sniff';
import { buildMediaKey } from '../conversation/ai-turn-engine';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import { isPauseExpired, onHumanReply } from '../inbox/ai-pause';
import {
  type AiResumeScheduler,
  resumeExpiredPause,
  scheduleAiResumeSafely,
} from '../inbox/ai-resume-queue';
import type { InboxEventPublisher } from '../inbox/inbox-events';
import { ensureAiConfig, toAiConfigDto } from '../shared/dto';
import { writeAudit } from '../shared/audit';
import type { AiReplyScheduler } from './ai-reply-queue';
import { beginPendingTurn, fenceAiTurns, healOwnEcho } from './ai-turn-store';
import { loadActiveMetaConnection } from './meta-credentials';
import { META_INBOUND_MEDIA_ATTEMPTS } from './meta-inbound-queue';
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from './meta-provider';
import { type MetaSenderRateLimit, hitMetaSenderRate } from './sender-rate-limit';

type Tx = Prisma.TransactionClient;

export const COEXISTENCE_HANDOFF_REASON = 'coexistence_phone_reply';

export interface MetaInboundDeps {
  resolveConnection?: (
    channelType: MetaChannelType,
    accountId: string,
  ) => Promise<ResolvedChannelConnection | null>;
  metaProvider: MetaProvider;
  cipher: TokenCipher;
  storage: ObjectStorage;
  aiReplies: Pick<AiReplyScheduler, 'schedule'>;
  /** Per-sender anti-spam: over budget, messages are stored but get no AI reply. */
  senderRateLimit: MetaSenderRateLimit;
  engagement?: Pick<EngagementScheduler, 'cancelFollowUp'>;
  publisher: InboxEventPublisher;
  /** Timed AI pause auto-resume after an owner echo (best-effort). */
  aiResume?: AiResumeScheduler;
  logger: Logger;
  now?: () => Date;
}

export type MetaInboundOutcome =
  | { status: 'skipped'; reason: 'unknown_account' | 'not_connected' | 'duplicate' | 'own_echo' }
  | { status: 'stored'; conversationId: string; messageId: string; aiScheduled: boolean }
  | { status: 'rate_limited'; conversationId: string; messageId: string }
  | { status: 'handoff'; conversationId: string; messageId: string };

interface StoredMedia {
  storageKey: string;
  mimeType: string;
}

/** Serializes contact / conversation creation per (tenant, channel, external user). */
async function lockContact(
  tx: Tx,
  tenantId: string,
  channelType: MetaChannelType,
  externalUserId: string,
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId} || ':contact:' || ${channelType} || ':' || ${externalUserId}))`,
  );
}

async function upsertContact(
  tx: Tx,
  input: {
    tenantId: string;
    channelType: MetaChannelType;
    externalUserId: string;
    profileName: string | null;
  },
): Promise<{ id: string }> {
  const contact = await tx.contact.upsert({
    where: {
      tenantId_channelType_externalUserId: {
        tenantId: input.tenantId,
        channelType: input.channelType,
        externalUserId: input.externalUserId,
      },
    },
    create: {
      tenantId: input.tenantId,
      channelType: input.channelType,
      externalUserId: input.externalUserId,
      displayName: input.profileName,
      // WhatsApp ids are E.164 digits; Instagram-scoped ids are not phone numbers.
      phone: input.channelType === 'WHATSAPP' ? `+${input.externalUserId}` : null,
    },
    update: {},
    select: { id: true, displayName: true },
  });
  // Fill a missing name from the WhatsApp profile, never overwrite staff edits.
  if (contact.displayName === null && input.profileName !== null) {
    await tx.contact.update({
      where: { id: contact.id },
      data: { displayName: input.profileName },
    });
  }
  return { id: contact.id };
}

/** Tolerated lead of the ingest stamp over this process's clock. */
const MAX_INGEST_CLOCK_SKEW_MS = 2_000;

const openConversationSelect = {
  id: true,
  mode: true,
  aiPausedUntil: true,
  humanTakeoverAt: true,
  lastMessageAt: true,
  lastCustomerMessageAt: true,
} as const;

async function lockAndReadConversation(tx: Tx, conversationId: string) {
  await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
  return tx.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: openConversationSelect,
  });
}

async function findOpenConversation(tx: Tx, contactId: string) {
  return tx.conversation.findFirst({
    where: { contactId, isSandbox: false, status: 'OPEN' },
    orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
    select: openConversationSelect,
  });
}

/** Out-of-order processing must never move a conversation's clock backwards. */
function latest(current: Date | null, candidate: Date): Date {
  return current !== null && current > candidate ? current : candidate;
}

function eventTime(event: { timestamp: string }, fallback: Date): Date {
  const at = new Date(event.timestamp);
  return Number.isNaN(at.getTime()) ? fallback : at;
}

export function createMetaInboundProcessor(deps: MetaInboundDeps) {
  const resolve = deps.resolveConnection ?? resolveChannelConnectionTenant;
  const now = deps.now ?? (() => new Date());
  const { logger } = deps;

  async function bestEffortDelete(key: string, correlationId: string): Promise<void> {
    try {
      await deps.storage.deleteObject(key);
    } catch (err: unknown) {
      logger.warn({ err, correlationId }, 'failed to delete inbound media object');
    }
  }

  /**
   * Downloads inbound media strictly outside any TX (token decrypted in a short
   * TX first). Retryable provider errors propagate (BullMQ retry) until the
   * final attempt; anything else degrades to a message without media.
   */
  async function downloadMedia(
    tenantId: string,
    connectionId: string,
    event: CustomerMessageEvent,
    finalAttempt: boolean,
    correlationId: string,
  ): Promise<StoredMedia | null> {
    if (event.media === null || event.contentType === 'TEXT') return null;
    const connection = await withTenantContext(tenantId, (tx) =>
      loadActiveMetaConnection(tx, deps.cipher, event.channelType, connectionId),
    );
    if (connection === null) return null;
    const isImage = event.contentType === 'IMAGE';
    try {
      const { buffer } = await deps.metaProvider.downloadMedia(
        {
          media: event.media,
          accessToken: connection.accessToken,
          maxBytes: isImage ? SANDBOX_IMAGE_MAX_BYTES : SANDBOX_AUDIO_MAX_BYTES,
        },
        AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
      );
      // Magic bytes decide the type; the declared MIME is never trusted.
      const sniffed = sniffMediaType(buffer);
      if (sniffed?.startsWith('image/') !== isImage) {
        logger.warn(
          { tenantId, correlationId },
          'inbound media type not supported; stored as text',
        );
        return null;
      }
      const storageKey = buildMediaKey(tenantId, MEDIA_EXT_BY_MIME[sniffed]);
      await deps.storage.putObject({ key: storageKey, contentType: sniffed, body: buffer });
      return { storageKey, mimeType: sniffed };
    } catch (err: unknown) {
      if (err instanceof MetaProviderError) {
        logger.warn({ tenantId, correlationId, err: err.toLog() }, 'inbound media download failed');
        if (err.retryable && !finalAttempt) throw err;
        return null;
      }
      throw err;
    }
  }

  async function handleCustomerMessage(
    resolved: ResolvedChannelConnection,
    event: CustomerMessageEvent,
    correlationId: string,
    finalAttempt: boolean,
    receivedAt: Date,
  ): Promise<MetaInboundOutcome> {
    const { tenantId } = resolved;
    // Cheap dedupe before any download (Meta redelivers on slow 200s), plus who
    // currently handles the conversation.
    const before = await withTenantContext(tenantId, async (tx) => {
      const exists = await tx.message.findFirst({
        where: { externalMessageId: event.externalMessageId },
        select: { id: true },
      });
      if (exists !== null) return 'duplicate';
      const conversation = await tx.conversation.findFirst({
        where: {
          isSandbox: false,
          status: 'OPEN',
          contact: { channelType: event.channelType, externalUserId: event.from },
        },
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        select: { mode: true, aiPausedUntil: true },
      });
      return conversation?.mode === 'HUMAN' && !isPauseExpired(conversation, now())
        ? 'human'
        : 'ai';
    });
    if (before === 'duplicate') return { status: 'skipped', reason: 'duplicate' };

    const media = await downloadMedia(
      tenantId,
      resolved.connectionId,
      event,
      finalAttempt,
      correlationId,
    );
    // Decided before the TX so that a dropped message never touches the pending
    // turn of the earlier, allowed ones. Counted after dedupe and media retries;
    // messages a human handles cost no AI budget.
    const rate = before === 'ai' ? await checkSenderRate(tenantId, event, correlationId) : null;
    const allowed = rate?.allowed !== false;
    let stored: {
      conversationId: string;
      messageId: string;
      mode: 'AI' | 'HUMAN';
      /** The AI turn that will answer this message, if any. */
      generation: number | null;
      debounceSeconds: number;
      /** A timed pause had expired and was resumed by this message (lazy fallback). */
      lazyResumed: boolean;
    } | null;
    try {
      stored = await withTenantContext(tenantId, async (tx) => {
        await lockContact(tx, tenantId, event.channelType, event.from);
        const duplicate = await tx.message.findFirst({
          where: { externalMessageId: event.externalMessageId },
          select: { id: true },
        });
        if (duplicate !== null) return null;
        const contact = await upsertContact(tx, {
          tenantId,
          channelType: event.channelType,
          externalUserId: event.from,
          profileName: event.profileName,
        });
        const config = toAiConfigDto(await ensureAiConfig(tx, tenantId));
        const tenant = await tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { timezone: true },
        });
        const found = await findOpenConversation(tx, contact.id);
        // Row lock + fresh read: a takeover either sees this message's turn or stops it.
        const conversation =
          (found === null ? null : await lockAndReadConversation(tx, found.id)) ??
          (await tx.conversation.create({
            data: {
              tenantId,
              contactId: contact.id,
              channelConnectionId: resolved.connectionId,
              isSandbox: false,
              mode: 'AI',
            },
            select: openConversationSelect,
          }));
        // Lazy fallback: a missed / delayed resume job never leaves the AI paused.
        const lazyResumed =
          conversation.mode === 'HUMAN' &&
          conversation.aiPausedUntil !== null &&
          (await resumeExpiredPause(tx, conversation.id));
        if (lazyResumed) {
          await writeAudit(tx, {
            tenantId,
            actorUserId: null,
            action: 'conversation.resumed.auto',
            resourceType: 'conversation',
            resourceId: conversation.id,
            metadata: { trigger: 'inbound_message' },
            correlationId,
          });
        }
        const mode = lazyResumed ? 'AI' : conversation.mode;
        // Message and pending turn commit together: a lost BullMQ job is recoverable.
        const generation =
          mode === 'AI' && allowed
            ? await beginPendingTurn(tx, conversation.id, config.messageDebounceSeconds)
            : null;
        const message = await tx.message.create({
          data: {
            tenantId,
            conversationId: conversation.id,
            aiGeneration: generation,
            senderType: 'CUSTOMER',
            contentType: media === null && event.text !== '' ? 'TEXT' : event.contentType,
            body: event.text,
            externalMessageId: event.externalMessageId,
            deliveryStatus: 'RECEIVED',
            isAfterHours: isAfterHours(receivedAt, tenant.timezone, config.businessHours, {
              is24x7: config.is24x7,
            }),
            correlationId,
            ...(media !== null && {
              mediaStorageKey: media.storageKey,
              mediaMimeType: media.mimeType,
            }),
            mediaMetadata: { sentAt: eventTime(event, receivedAt).toISOString() },
            createdAt: receivedAt,
          },
          select: { id: true, createdAt: true },
        });
        await tx.conversation.update({
          where: { id: conversation.id },
          data: {
            unreadCount: { increment: 1 },
            lastMessageAt: latest(conversation.lastMessageAt, message.createdAt),
            lastCustomerMessageAt: latest(conversation.lastCustomerMessageAt, message.createdAt),
            channelConnectionId: resolved.connectionId,
          },
        });
        return {
          conversationId: conversation.id,
          messageId: message.id,
          mode,
          generation,
          debounceSeconds: config.messageDebounceSeconds,
          lazyResumed,
        };
      });
    } catch (err: unknown) {
      if (isUniqueViolationOnModel(err, 'Message')) {
        stored = null;
      } else {
        if (media !== null) await bestEffortDelete(media.storageKey, correlationId);
        throw err;
      }
    }
    if (stored === null) {
      if (media !== null) await bestEffortDelete(media.storageKey, correlationId);
      return { status: 'skipped', reason: 'duplicate' };
    }

    await deps.publisher.publish(tenantId, 'message.created', stored.conversationId);
    if (stored.lazyResumed) {
      await deps.publisher.publish(tenantId, 'conversation.updated', stored.conversationId);
    }
    if (stored.mode !== 'AI') {
      // Human handoff: the AI stays silent.
      return {
        status: 'stored',
        conversationId: stored.conversationId,
        messageId: stored.messageId,
        aiScheduled: false,
      };
    }
    if (rate !== null && !rate.allowed) {
      // Kept in the Inbox for staff, but no AI turn (no OpenAI cost). Warn once per window; later drops in the same window log at debug.
      const { rule } = deps.senderRateLimit;
      const fields = {
        tenantId,
        channel: event.channelType,
        conversationId: stored.conversationId,
        correlationId,
        count: rate.count,
        limit: rule.limit,
        windowSec: rule.windowSec,
        retryAfterSec: rate.retryAfterSec,
      };
      if (rate.count === rule.limit + 1) {
        logger.warn(fields, 'meta sender rate limit exceeded; AI reply skipped');
      } else {
        logger.debug(fields, 'meta sender still rate limited; AI reply skipped');
      }
      return {
        status: 'rate_limited',
        conversationId: stored.conversationId,
        messageId: stored.messageId,
      };
    }
    return {
      status: 'stored',
      conversationId: stored.conversationId,
      messageId: stored.messageId,
      aiScheduled:
        stored.generation !== null &&
        (await scheduleReply(
          { tenantId, conversationId: stored.conversationId, correlationId },
          stored.generation,
          stored.debounceSeconds,
        )),
    };
  }

  /** Fails open: a Redis outage must not cost the customer their reply (plan quota still applies). */
  async function checkSenderRate(
    tenantId: string,
    event: CustomerMessageEvent,
    correlationId: string,
  ) {
    try {
      return await hitMetaSenderRate(deps.senderRateLimit, tenantId, event.channelType, event.from);
    } catch (err: unknown) {
      logger.warn({ err, tenantId, correlationId }, 'meta sender rate limit unavailable; allowed');
      return null;
    }
  }

  /** The turn is already durable: if enqueueing fails, the sweeper picks it up. */
  async function scheduleReply(
    target: { tenantId: string; conversationId: string; correlationId: string },
    generation: number,
    debounceSeconds: number,
  ): Promise<boolean> {
    try {
      await deps.aiReplies.schedule({ ...target, generation }, debounceSeconds * 1000);
      return true;
    } catch (err: unknown) {
      logger.warn(
        { err, ...target, generation },
        'ai reply enqueue failed; the sweeper will recover it',
      );
      return false;
    }
  }

  /**
   * Echo of a business-side message. Ours (already stored with this
   * externalMessageId) → NOOP. New → the owner replied from the WhatsApp
   * Business App / Instagram app: persist as AGENT and hand the conversation to
   * a human, creating contact + conversation (directly in HUMAN mode) when the
   * owner wrote first.
   */
  async function handleEcho(
    resolved: ResolvedChannelConnection,
    event: EchoEvent,
    correlationId: string,
    receivedAt: Date,
  ): Promise<MetaInboundOutcome> {
    const { tenantId } = resolved;
    // The echo's handoff plus the timed-pause end to schedule after commit.
    type EchoResult = MetaInboundOutcome & { pausedUntil?: Date | null; healed?: string };
    let outcome: EchoResult;
    try {
      outcome = await withTenantContext(tenantId, async (tx): Promise<EchoResult> => {
        await lockContact(tx, tenantId, event.channelType, event.recipientId);
        // Ours: the text id, or the id of a voice note sent alongside an AI reply.
        const own = await tx.message.findFirst({
          where: {
            OR: [
              { externalMessageId: event.externalMessageId },
              {
                mediaMetadata: {
                  path: ['audioExternalMessageId'],
                  equals: event.externalMessageId,
                },
              },
            ],
          },
          select: { id: true },
        });
        if (own !== null) return { status: 'skipped', reason: 'own_echo' };

        const at = now();
        const contact = await upsertContact(tx, {
          tenantId,
          channelType: event.channelType,
          externalUserId: event.recipientId,
          profileName: null,
        });
        const found = await findOpenConversation(tx, contact.id);
        // Row lock + fresh read: serializes with Live Inbox replies / takeovers.
        const existing = found === null ? null : await lockAndReadConversation(tx, found.id);
        // Ours too: a message whose send outcome was not recorded (yet).
        if (
          existing !== null &&
          (await healOwnEcho(tx, {
            tenantId,
            channelType: event.channelType,
            conversationId: existing.id,
            text: event.text,
            externalMessageId: event.externalMessageId,
          }))
        ) {
          return { status: 'skipped', reason: 'own_echo', healed: existing.id };
        }
        const config = await ensureAiConfig(tx, tenantId);
        const transition = onHumanReply(existing ?? { mode: 'AI', aiPausedUntil: null }, {
          now: at,
          minutes: config.humanReplyPauseMinutes,
          source: 'coexistence_echo',
          takeoverAt: existing?.humanTakeoverAt ?? null,
        });
        const pausedUntil = transition.kind === 'unchanged' ? null : transition.until;
        const conversation =
          existing ??
          (await tx.conversation.create({
            data: {
              tenantId,
              contactId: contact.id,
              channelConnectionId: resolved.connectionId,
              isSandbox: false,
              ...(transition.kind === 'unchanged'
                ? {
                    mode: 'HUMAN',
                    handoffReason: COEXISTENCE_HANDOFF_REASON,
                    humanTakeoverAt: at,
                  }
                : transition.update),
            },
            select: openConversationSelect,
          }));
        const message = await tx.message.create({
          data: {
            tenantId,
            conversationId: conversation.id,
            senderType: 'AGENT',
            contentType: 'TEXT',
            body: event.text,
            externalMessageId: event.externalMessageId,
            deliveryStatus: 'SENT',
            correlationId,
            createdAt: receivedAt,
          },
          select: { id: true, createdAt: true },
        });
        const transitioned = existing === null || existing.mode === 'AI';
        await tx.conversation.update({
          where: { id: conversation.id },
          data: {
            unreadCount: 0,
            // Re-linked / reconnected number: route future AI replies through it.
            channelConnectionId: resolved.connectionId,
            lastMessageAt: latest(conversation.lastMessageAt, message.createdAt),
            // Start / extend a timed pause; a permanent handover stays permanent.
            ...(existing !== null && transition.kind !== 'unchanged' && transition.update),
          },
        });
        if (existing !== null) await fenceAiTurns(tx, existing.id);
        if (transitioned) {
          await writeAudit(tx, {
            tenantId,
            actorUserId: null,
            action: 'conversation.handoff.coexistence',
            resourceType: 'conversation',
            resourceId: conversation.id,
            metadata: { channel: event.channelType, newConversation: existing === null },
            correlationId,
          });
        }
        return {
          status: 'handoff',
          conversationId: conversation.id,
          messageId: message.id,
          pausedUntil,
        };
      });
    } catch (err: unknown) {
      if (isUniqueViolationOnModel(err, 'Message')) {
        return { status: 'skipped', reason: 'own_echo' };
      }
      throw err;
    }
    const { pausedUntil: echoPausedUntil = null, healed, ...handoff } = outcome;
    if (healed !== undefined) {
      logger.info(
        { tenantId, conversationId: healed, correlationId },
        'unrecorded ai reply confirmed by its echo',
      );
      await deps.publisher.publish(tenantId, 'message.created', healed);
    }
    if (outcome.status !== 'handoff') return handoff;

    if (deps.engagement !== undefined) {
      await deps.engagement.cancelFollowUp(outcome.conversationId);
    }
    if (echoPausedUntil !== null) {
      await scheduleAiResumeSafely(
        deps.aiResume,
        logger,
        { tenantId, conversationId: outcome.conversationId, correlationId },
        echoPausedUntil,
      );
    }
    await deps.publisher.publish(tenantId, 'message.created', outcome.conversationId);
    await deps.publisher.publish(tenantId, 'conversation.updated', outcome.conversationId);
    return handoff;
  }

  return {
    async process(
      payload: MetaInboundJobPayload,
      options: { finalAttempt: boolean } = { finalAttempt: true },
    ): Promise<MetaInboundOutcome> {
      const { event, correlationId } = payload;
      const resolved = await resolve(event.channelType, event.accountId);
      if (resolved === null) {
        logger.warn(
          { channel: event.channelType, correlationId },
          'meta event for an unknown account; skipped',
        );
        return { status: 'skipped', reason: 'unknown_account' };
      }
      if (resolved.status !== 'CONNECTED') {
        logger.warn(
          { tenantId: resolved.tenantId, connectionId: resolved.connectionId, correlationId },
          'meta event for a channel that is not connected; skipped',
        );
        return { status: 'skipped', reason: 'not_connected' };
      }
      // Ingest order. The monotonic stamp may run a few ms ahead within a
      // burst (kept as is); a stamp further ahead means API/worker clock skew,
      // clamped so a customer message never dates after the reply it triggers.
      const current = now();
      const stamped = payload.receivedAt === undefined ? current : new Date(payload.receivedAt);
      const receivedAt =
        stamped.getTime() - current.getTime() > MAX_INGEST_CLOCK_SKEW_MS ? current : stamped;
      return event.kind === 'echo'
        ? handleEcho(resolved, event, correlationId, receivedAt)
        : handleCustomerMessage(resolved, event, correlationId, options.finalAttempt, receivedAt);
    },
  };
}

export type MetaInboundProcessor = ReturnType<typeof createMetaInboundProcessor>;

export interface MetaInboundWorker {
  worker: Worker<MetaInboundJobPayload, MetaInboundOutcome>;
  close(): Promise<void>;
}

export function createMetaInboundWorker(deps: {
  connection: Redis;
  prefix: string;
  processor: MetaInboundProcessor;
  logger: Logger;
  concurrency?: number;
}): MetaInboundWorker {
  const handler = async (job: Job<unknown, MetaInboundOutcome>): Promise<MetaInboundOutcome> => {
    const parsed = MetaInboundJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: META_INBOUND_QUEUE }, 'invalid meta inbound job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const attempts = job.opts.attempts ?? 1;
    const outcome = await deps.processor.process(parsed.data, {
      // Media is given up earlier than the message itself.
      finalAttempt: job.attemptsMade + 1 >= Math.min(attempts, META_INBOUND_MEDIA_ATTEMPTS),
    });
    deps.logger.info(
      {
        jobId: job.id,
        kind: parsed.data.event.kind,
        channel: parsed.data.event.channelType,
        correlationId: parsed.data.correlationId,
        outcome: outcome.status,
      },
      'meta inbound event processed',
    );
    return outcome;
  };
  const worker = new Worker<MetaInboundJobPayload, MetaInboundOutcome>(
    META_INBOUND_QUEUE,
    handler,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 5 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'meta inbound worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
