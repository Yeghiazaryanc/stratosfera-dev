import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type ConversationMode,
  HUMAN_REPLY_PAUSE_DEFAULT_MINUTES,
  HandoffReasonSchema,
  type InboxConversation,
  InboxConversationSchema,
  type InboxConversationPage,
  type InboxListQuery,
  type InboxMessage,
  InboxMessageSchema,
  type InboxMessagePage,
  type InboxMessagesQuery,
  type InboxSummary,
  META_FREEFORM_WINDOW_MS,
  type SendAgentMessageResponse,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import type { Logger } from '../../lib/logger';
import { ObjectNotFoundError, type ObjectStorage } from '../../lib/storage/object-storage';
import type { TokenCipher } from '../../lib/token-crypto';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import { fenceAiTurns } from '../meta/ai-turn-store';
import { loadActiveMetaConnection } from '../meta/meta-credentials';
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from '../meta/meta-provider';
import { writeAudit } from '../shared/audit';
import { toMessageDto } from '../shared/dto';
import { onHumanReply, onPermanentHandover, onResume, pauseKindOf } from './ai-pause';
import {
  type AiResumeScheduler,
  cancelAiResumeSafely,
  scheduleAiResumeSafely,
} from './ai-resume-queue';
import type { InboxEventPublisher } from './inbox-events';

type Tx = Prisma.TransactionClient;

export const MANUAL_TAKEOVER_REASON = 'manual_takeover';
const MEDIA_READ_MAX_BYTES = 12 * 1024 * 1024;
const PREVIEW_MAX_CHARS = 140;
const META_CHANNELS = ['WHATSAPP', 'INSTAGRAM'] as const;

interface Actor {
  tenantId: string;
  userId: string;
}

export interface InboxServiceDeps {
  metaProvider: MetaProvider;
  cipher: TokenCipher;
  storage: ObjectStorage;
  engagement?: Pick<EngagementScheduler, 'cancelFollowUp'>;
  publisher: InboxEventPublisher;
  /** Timed AI pause auto-resume (absent → only the lazy inbound fallback resumes). */
  aiResume?: AiResumeScheduler;
  logger: Logger;
  now: () => Date;
}

const conversationSelect = {
  id: true,
  mode: true,
  handoffReason: true,
  humanTakeoverAt: true,
  aiPausedUntil: true,
  unreadCount: true,
  lastMessageAt: true,
  lastCustomerMessageAt: true,
  contact: {
    select: { id: true, displayName: true, phone: true, email: true, channelType: true },
  },
  messages: {
    // The preview never shows an AI reply the customer has not received.
    where: { NOT: { senderType: 'AI', deliveryStatus: { in: ['QUEUED', 'FAILED'] } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { body: true, senderType: true, contentType: true },
  },
} satisfies Prisma.ConversationSelect;

type ConversationRow = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

/** Every Inbox query is scoped to real (non-sandbox) Meta conversations. */
const INBOX_SCOPE = {
  isSandbox: false,
  contact: { channelType: { in: [...META_CHANNELS] } },
} satisfies Prisma.ConversationWhereInput;

function preview(row: ConversationRow): string | null {
  const last = row.messages[0];
  if (last === undefined) return null;
  const text =
    last.body !== ''
      ? last.body
      : last.contentType === 'AUDIO'
        ? '🎤'
        : last.contentType === 'IMAGE'
          ? '📷'
          : '';
  const chars = Array.from(text);
  return chars.length <= PREVIEW_MAX_CHARS
    ? text
    : `${chars.slice(0, PREVIEW_MAX_CHARS - 1).join('')}…`;
}

function canReplyFreeform(lastCustomerMessageAt: Date | null, nowMs: number): boolean {
  return (
    lastCustomerMessageAt !== null &&
    nowMs - lastCustomerMessageAt.getTime() < META_FREEFORM_WINDOW_MS
  );
}

export function inboxMediaUrl(messageId: string): string {
  return `/api/v1/inbox/media/${messageId}`;
}

/** Row lock: serializes pause / takeover / resume writers of one conversation. */
async function lockConversation(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${id}::uuid FOR UPDATE`;
}

async function findInboxConversation(tx: Tx, id: string) {
  const row = await tx.conversation.findFirst({
    where: { id, ...INBOX_SCOPE },
    select: conversationSelect,
  });
  if (row === null) throw new AppError('NOT_FOUND', 'Conversation not found');
  return row;
}

export function createInboxService(deps: InboxServiceDeps) {
  const { logger, now } = deps;

  function toConversationDto(row: ConversationRow): InboxConversation {
    const reason = HandoffReasonSchema.safeParse(row.handoffReason);
    return InboxConversationSchema.parse({
      id: row.id,
      channelType: row.contact.channelType,
      mode: row.mode,
      handoffReason: row.mode === 'HUMAN' && reason.success ? reason.data : null,
      handoffAt: row.mode === 'HUMAN' ? (row.humanTakeoverAt?.toISOString() ?? null) : null,
      aiPausedUntil: row.mode === 'HUMAN' ? (row.aiPausedUntil?.toISOString() ?? null) : null,
      pauseKind: pauseKindOf(row),
      unreadCount: row.unreadCount,
      lastMessageAt: row.lastMessageAt.toISOString(),
      lastCustomerMessageAt: row.lastCustomerMessageAt?.toISOString() ?? null,
      canReplyFreeform: canReplyFreeform(row.lastCustomerMessageAt, now().getTime()),
      lastMessagePreview: preview(row),
      lastMessageSenderType: row.messages[0]?.senderType ?? null,
      contact: row.contact,
    });
  }

  function toInboxMessage(
    row: Parameters<typeof toMessageDto>[0] & { senderUser: { fullName: string } | null },
  ): InboxMessage {
    const base = toMessageDto(row);
    return InboxMessageSchema.parse({
      ...base,
      media: base.media === null ? null : { ...base.media, url: inboxMediaUrl(row.id) },
      deliveryStatus: row.deliveryStatus,
      senderName: row.senderUser?.fullName ?? null,
    });
  }

  /**
   * After a takeover: drops the pending follow-up. Never throws: the takeover is
   * already committed, and the follow-up itself skips HUMAN conversations.
   */
  async function cancelFollowUpSafely(
    tenantId: string,
    conversationId: string,
    correlationId: string,
  ): Promise<void> {
    try {
      await deps.engagement?.cancelFollowUp(conversationId);
    } catch (err: unknown) {
      logger.warn({ err, tenantId, conversationId, correlationId }, 'follow-up cancel failed');
    }
  }

  return {
    async list(tenantId: string, query: InboxListQuery): Promise<InboxConversationPage> {
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const search = query.search;
      const rows = await withTenantContext(tenantId, (tx) =>
        tx.conversation.findMany({
          where: {
            ...INBOX_SCOPE,
            ...(query.channel !== undefined && { contact: { channelType: query.channel } }),
            ...(query.mode !== undefined && { mode: query.mode }),
            ...(search !== undefined && {
              AND: [
                {
                  contact: {
                    OR: [
                      { displayName: { contains: search, mode: 'insensitive' } },
                      { phone: { contains: search } },
                      { email: { contains: search, mode: 'insensitive' } },
                    ],
                  },
                },
              ],
            }),
            ...(cursor !== null && {
              OR: [
                { lastMessageAt: { lt: cursor.createdAt } },
                { lastMessageAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          select: conversationSelect,
        }),
      );
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toConversationDto),
        nextCursor:
          rows.length > query.limit && last !== undefined
            ? encodeCursor({ createdAt: last.lastMessageAt, id: last.id })
            : null,
      };
    },

    async summary(tenantId: string): Promise<InboxSummary> {
      return withTenantContext(tenantId, async (tx) => {
        const unread = await tx.conversation.aggregate({
          where: { ...INBOX_SCOPE, status: 'OPEN' },
          _sum: { unreadCount: true },
        });
        const needsHuman = await tx.conversation.count({
          where: { ...INBOX_SCOPE, status: 'OPEN', mode: 'HUMAN', unreadCount: { gt: 0 } },
        });
        return { unreadTotal: unread._sum.unreadCount ?? 0, needsHuman };
      });
    },

    async getConversation(tenantId: string, id: string): Promise<InboxConversation> {
      return toConversationDto(
        await withTenantContext(tenantId, (tx) => findInboxConversation(tx, id)),
      );
    },

    /** Newest first; opening the first page marks the conversation read. */
    async listMessages(
      tenantId: string,
      conversationId: string,
      query: InboxMessagesQuery,
    ): Promise<InboxMessagePage> {
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const { rows, markedRead } = await withTenantContext(tenantId, async (tx) => {
        const conv = await findInboxConversation(tx, conversationId);
        const messages = await tx.message.findMany({
          where: {
            conversationId,
            ...(cursor !== null && {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          include: { senderUser: { select: { fullName: true } } },
        });
        const read = cursor === null && conv.unreadCount > 0;
        if (read) {
          await tx.conversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } });
        }
        return { rows: messages, markedRead: read };
      });
      if (markedRead)
        await deps.publisher.publish(tenantId, 'conversation.updated', conversationId);
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toInboxMessage),
        nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
      };
    },

    async markRead(tenantId: string, conversationId: string): Promise<void> {
      await withTenantContext(tenantId, async (tx) => {
        await findInboxConversation(tx, conversationId);
        await tx.conversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } });
      });
      await deps.publisher.publish(tenantId, 'conversation.updated', conversationId);
    },

    async setMode(
      actor: Actor,
      conversationId: string,
      mode: ConversationMode,
      correlationId: string,
    ): Promise<InboxConversation> {
      const { row, draftRemoved } = await withTenantContext(actor.tenantId, async (tx) => {
        await lockConversation(tx, conversationId);
        const conv = await findInboxConversation(tx, conversationId);
        // A takeover on a timed pause is an upgrade to permanent (same mode, new state).
        const upgrade = mode === 'HUMAN' && conv.mode === 'HUMAN' && conv.aiPausedUntil !== null;
        // Also when handing back: the AI only answers what arrives from now on.
        const removed =
          (mode === 'HUMAN' || conv.mode !== mode) && (await fenceAiTurns(tx, conversationId));
        if (conv.mode !== mode || upgrade) {
          await tx.conversation.update({
            where: { id: conversationId },
            data:
              mode === 'HUMAN' ? onPermanentHandover(MANUAL_TAKEOVER_REASON, now()) : onResume(),
          });
          await writeAudit(tx, {
            tenantId: actor.tenantId,
            actorUserId: actor.userId,
            action:
              mode === 'HUMAN' ? 'conversation.handoff.manual' : 'conversation.returned_to_ai',
            resourceType: 'conversation',
            resourceId: conversationId,
            metadata: {
              from: conv.mode,
              to: mode,
              ...(upgrade && { upgradedFrom: 'timed_pause' }),
            },
            correlationId,
          });
        }
        return { row: await findInboxConversation(tx, conversationId), draftRemoved: removed };
      });
      // Only this event makes open threads refetch their messages.
      if (draftRemoved) {
        await deps.publisher.publish(actor.tenantId, 'message.created', conversationId);
      }
      if (mode === 'HUMAN') {
        await cancelFollowUpSafely(actor.tenantId, conversationId, correlationId);
      }
      // Both a permanent takeover and a manual resume end any timed pause.
      await cancelAiResumeSafely(deps.aiResume, logger, {
        tenantId: actor.tenantId,
        conversationId,
        correlationId,
      });
      await deps.publisher.publish(actor.tenantId, 'conversation.updated', conversationId);
      return toConversationDto(row);
    },

    /**
     * Manual agent reply: guard + token in a short TX, takeover from the AI in a
     * second one, Graph send strictly outside any TX, then persist the message.
     * The takeover commits first so the AI cannot answer alongside the agent; it
     * stays even if the send fails, because a human is clearly at work.
     */
    async sendAgentMessage(
      actor: Actor,
      conversationId: string,
      body: string,
      correlationId: string,
    ): Promise<SendAgentMessageResponse> {
      const prepared = await withTenantContext(actor.tenantId, async (tx) => {
        const conv = await tx.conversation.findFirst({
          where: { id: conversationId, ...INBOX_SCOPE },
          select: {
            channelConnectionId: true,
            lastCustomerMessageAt: true,
            contact: { select: { channelType: true, externalUserId: true } },
          },
        });
        if (conv === null) throw new AppError('NOT_FOUND', 'Conversation not found');
        const channelType = conv.contact.channelType === 'INSTAGRAM' ? 'INSTAGRAM' : 'WHATSAPP';
        const connection =
          (conv.channelConnectionId === null
            ? null
            : await loadActiveMetaConnection(
                tx,
                deps.cipher,
                channelType,
                conv.channelConnectionId,
              )) ?? (await loadActiveMetaConnection(tx, deps.cipher, channelType));
        return { conv, channelType, connection } as const;
      });
      if (prepared.connection === null) {
        throw new AppError(
          'CONFLICT',
          'The channel is not connected. Reconnect it on the Channels page.',
        );
      }
      if (!canReplyFreeform(prepared.conv.lastCustomerMessageAt, now().getTime())) {
        throw new AppError(
          'CONFLICT',
          'The 24-hour messaging window has closed. Meta only allows template messages until the customer writes again.',
        );
      }
      const takeover = await withTenantContext(actor.tenantId, async (tx) => {
        // Serializes concurrent replies / takeovers on this conversation.
        await lockConversation(tx, conversationId);
        const conv = await findInboxConversation(tx, conversationId);
        const config = await tx.aiConfig.findUnique({
          where: { tenantId: actor.tenantId },
          select: { humanReplyPauseMinutes: true },
        });
        const transition = onHumanReply(conv, {
          now: now(),
          minutes: config?.humanReplyPauseMinutes ?? HUMAN_REPLY_PAUSE_DEFAULT_MINUTES,
          source: 'inbox_reply',
          takeoverAt: conv.humanTakeoverAt,
        });
        const draftRemoved = await fenceAiTurns(tx, conversationId);
        if (transition.kind === 'unchanged') {
          return { draftRemoved, tookOver: false, pausedUntil: null };
        }
        await tx.conversation.update({ where: { id: conversationId }, data: transition.update });
        await writeAudit(tx, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action:
            transition.kind === 'paused'
              ? 'conversation.paused.human_reply'
              : 'conversation.pause_extended.human_reply',
          resourceType: 'conversation',
          resourceId: conversationId,
          metadata: {
            from: conv.mode,
            to: 'HUMAN',
            trigger: 'agent_reply',
            until: transition.until.toISOString(),
          },
          correlationId,
        });
        return { draftRemoved, tookOver: conv.mode === 'AI', pausedUntil: transition.until };
      });
      const { pausedUntil } = takeover;
      if (takeover.draftRemoved) {
        await deps.publisher.publish(actor.tenantId, 'message.created', conversationId);
      }
      if (takeover.tookOver)
        await cancelFollowUpSafely(actor.tenantId, conversationId, correlationId);
      if (pausedUntil !== null) {
        await scheduleAiResumeSafely(
          deps.aiResume,
          logger,
          { tenantId: actor.tenantId, conversationId, correlationId },
          pausedUntil,
        );
        await deps.publisher.publish(actor.tenantId, 'conversation.updated', conversationId);
      }

      let externalMessageId: string;
      try {
        ({ externalMessageId } = await deps.metaProvider.sendTextMessage(
          {
            channelType: prepared.channelType,
            accountId: prepared.connection.accountId,
            accessToken: prepared.connection.accessToken,
            recipientId: prepared.conv.contact.externalUserId,
            text: body,
          },
          AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
        ));
      } catch (err: unknown) {
        if (err instanceof MetaProviderError) {
          logger.warn(
            { tenantId: actor.tenantId, conversationId, correlationId, err: err.toLog() },
            'agent reply send failed',
          );
          if (err.kind === 'outside_window') {
            throw new AppError('CONFLICT', 'The 24-hour messaging window has closed.', {
              cause: err,
            });
          }
          throw new AppError(
            'SERVICE_UNAVAILABLE',
            'The message could not be delivered. Please retry.',
            {
              cause: err,
            },
          );
        }
        throw err;
      }

      const { message, conversation } = await withTenantContext(actor.tenantId, async (tx) => {
        await lockConversation(tx, conversationId);
        const created = await tx.message.create({
          data: {
            tenantId: actor.tenantId,
            conversationId,
            senderType: 'AGENT',
            senderUserId: actor.userId,
            contentType: 'TEXT',
            body,
            externalMessageId,
            deliveryStatus: 'SENT',
            correlationId,
          },
          include: { senderUser: { select: { fullName: true } } },
        });
        await tx.conversation.update({
          where: { id: conversationId },
          data: { unreadCount: 0, lastMessageAt: created.createdAt },
        });
        return {
          message: created,
          conversation: await findInboxConversation(tx, conversationId),
        };
      });
      await deps.publisher.publish(actor.tenantId, 'message.created', conversationId);
      await deps.publisher.publish(actor.tenantId, 'conversation.updated', conversationId);
      return { message: toInboxMessage(message), conversation: toConversationDto(conversation) };
    },

    /** Tenant-scoped (RLS + explicit non-sandbox Meta scope) media download: no IDOR. */
    async getMedia(
      tenantId: string,
      messageId: string,
    ): Promise<{ body: Buffer; mimeType: string }> {
      const row = await withTenantContext(tenantId, (tx) =>
        tx.message.findFirst({
          where: { id: messageId, conversation: INBOX_SCOPE, mediaStorageKey: { not: null } },
          select: { mediaStorageKey: true, mediaMimeType: true },
        }),
      );
      const storageKey = row?.mediaStorageKey ?? null;
      const mimeType = row?.mediaMimeType ?? null;
      if (storageKey === null || mimeType === null)
        throw new AppError('NOT_FOUND', 'Media not found');
      try {
        return {
          body: await deps.storage.getObjectBuffer(storageKey, MEDIA_READ_MAX_BYTES),
          mimeType,
        };
      } catch (err: unknown) {
        if (err instanceof ObjectNotFoundError) {
          throw new AppError('NOT_FOUND', 'Media not found', { cause: err });
        }
        throw err;
      }
    },
  };
}

export type InboxService = ReturnType<typeof createInboxService>;
