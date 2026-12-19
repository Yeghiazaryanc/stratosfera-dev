import { withTenantContext } from '@stratosfera/db';
import {
  AI_REPLY_DEBOUNCE_QUEUE,
  type DebounceJobPayload,
  DebounceJobPayloadSchema,
  type MessageContentType,
  type MetaChannelType,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import type { ObjectStorage } from '../../lib/storage/object-storage';
import type { TokenCipher } from '../../lib/token-crypto';
import { LlmProviderError } from '../ai/llm-provider';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import { MediaProviderError, type MediaTokenUsage } from '../ai/media-provider';
import {
  type AiTurnEngine,
  type ChannelBookingMode,
  TokenBudgetExceededError,
  type TurnContext,
  type VoiceReply,
  detectedLanguageOf,
  isCalendarLeadCaptureMode,
  loadTurnContext,
  persistUsage,
  replyTextOf,
} from '../conversation/ai-turn-engine';
import { combineToolsets, createHandoffToolset } from '../conversation/handoff-tool';
import { onPermanentHandover } from '../inbox/ai-pause';
import { type AiResumeScheduler, cancelAiResumeSafely } from '../inbox/ai-resume-queue';
import type { InboxEventPublisher } from '../inbox/inbox-events';
import {
  type QuotaAlertLevel,
  checkAiReplyAllowance,
  claimQuotaAlert,
} from '../billing/quota.service';
import { handoffManagerEmail, quotaAlertEmail } from '../notifications/email-messages';
import type { EmailProvider } from '../notifications/email-provider';
import { writeAudit } from '../shared/audit';
import type { DebounceStore } from './debounce-store';
import { type ActiveMetaConnection, loadActiveMetaConnection } from './meta-credentials';
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from './meta-provider';

export const AI_ESCALATION_REASON = 'ai_escalation';
/** Ceiling for reading a stored inbound media object back for Vision / STT. */
const MEDIA_READ_MAX_BYTES = 12 * 1024 * 1024;
const PROVIDER_FAILURE_NOTE =
  'AI reply could not be generated. The customer is waiting — please reply manually.';

export interface DebouncedReplyDeps {
  engine: AiTurnEngine;
  /** Live booking needs a connected calendar; otherwise Safe Lead-Capture Mode. */
  calendarService: Pick<CalendarConnectionService, 'getActiveConnection'>;
  debounce: DebounceStore;
  metaProvider: MetaProvider;
  cipher: TokenCipher;
  storage: ObjectStorage;
  publisher: InboxEventPublisher;
  /** Escalation is a permanent handover: drops any pending timed-pause resume. */
  aiResume?: AiResumeScheduler;
  /** OWNER / ADMIN alert when the AI hands a conversation over. */
  emailProvider?: EmailProvider;
  webOrigin: string;
  logger: Logger;
  now?: () => Date;
}

export type DebouncedReplyOutcome =
  | { status: 'superseded' | 'empty' | 'not_found' | 'skipped_human' | 'budget_exhausted' }
  /** Plan quota / subscription gate: the customer message stays in the Inbox for humans. */
  | { status: 'quota_exhausted' | 'subscription_inactive' }
  | { status: 'no_channel' | 'already_sent' }
  | { status: 'sent'; handoff: boolean; voice: boolean; batched: number; resumed: boolean };

interface BatchMessage {
  id: string;
  body: string;
  contentType: MessageContentType;
  mediaStorageKey: string | null;
  mediaMimeType: string | null;
  mediaTranscript: string | null;
  createdAt: Date;
}

interface Recipient {
  channelType: MetaChannelType;
  externalUserId: string;
  displayName: string | null;
}

/** The AI message row of this generation (written before the Graph send). */
interface TurnRow {
  id: string;
  body: string;
}

function isMetaChannel(value: string): value is MetaChannelType {
  return value === 'WHATSAPP' || value === 'INSTAGRAM';
}

function mediaNote(contentType: MessageContentType, reason: 'unavailable' | 'failed'): string {
  const what = contentType === 'AUDIO' ? 'a voice message' : 'a photo';
  return reason === 'unavailable'
    ? `[The customer sent ${what} that could not be loaded]`
    : `[The customer sent ${what} that could not be processed]`;
}

export function createDebouncedReplyProcessor(deps: DebouncedReplyDeps) {
  const { engine, logger } = deps;
  const now = deps.now ?? (() => new Date());

  /** Vision / STT for buffered media, strictly outside any TX. */
  async function understandBatch(
    tenantId: string,
    ctx: TurnContext,
    batch: readonly BatchMessage[],
    correlationId: string,
  ): Promise<{
    text: string;
    intentText: string;
    transcripts: Map<string, string>;
    usage: MediaTokenUsage[];
    mediaOnlyKind: MessageContentType | null;
  }> {
    const parts: string[] = [];
    const intents: string[] = [];
    const transcripts = new Map<string, string>();
    const usage: MediaTokenUsage[] = [];
    let mediaOnlyKind: MessageContentType | null = null;
    for (const m of batch) {
      if (m.contentType !== 'IMAGE' && m.contentType !== 'AUDIO') {
        parts.push(m.body);
        intents.push(m.body);
        continue;
      }
      if (m.mediaTranscript !== null) {
        // Already understood on an earlier attempt.
        const text = m.body === '' ? m.mediaTranscript : `${m.body}\n\n${m.mediaTranscript}`;
        parts.push(text);
        intents.push(text);
        continue;
      }
      if (!ctx.config.visionEnabled) {
        // Polite media fallback when the batch has nothing else to answer.
        if (m.body === '') mediaOnlyKind ??= m.contentType;
        parts.push(m.body);
        intents.push(m.body);
        continue;
      }
      if (m.mediaStorageKey === null || m.mediaMimeType === null) {
        parts.push(m.body === '' ? mediaNote(m.contentType, 'unavailable') : m.body);
        intents.push(m.body);
        continue;
      }
      try {
        const bytes = await deps.storage.getObjectBuffer(m.mediaStorageKey, MEDIA_READ_MAX_BYTES);
        const ext = m.mediaStorageKey.slice(m.mediaStorageKey.lastIndexOf('.') + 1);
        const understood = await engine.understandMedia(
          ctx,
          {
            kind: m.contentType,
            bytes,
            mimeType: m.mediaMimeType,
            filename: `voice-note.${ext}`,
          },
          m.body,
        );
        transcripts.set(m.id, understood.summary);
        parts.push(understood.llmText);
        intents.push(understood.intentText);
        usage.push(...understood.usage);
      } catch (err: unknown) {
        if (!(err instanceof MediaProviderError)) throw err;
        logger.warn(
          { tenantId, correlationId, err: { kind: err.kind, httpStatus: err.httpStatus } },
          'omnichannel media understanding failed; continuing without it',
        );
        parts.push(m.body === '' ? mediaNote(m.contentType, 'failed') : m.body);
        intents.push(m.body);
      }
    }
    const text = parts.filter((p) => p.trim() !== '').join('\n');
    return {
      text,
      intentText: intents.filter((p) => p.trim() !== '').join('\n'),
      transcripts,
      usage,
      mediaOnlyKind: text === '' ? mediaOnlyKind : null,
    };
  }

  async function markFailed(
    tenantId: string,
    conversationId: string,
    rowId: string,
  ): Promise<void> {
    await withTenantContext(tenantId, (tx) =>
      tx.message.updateMany({
        where: { id: rowId, conversationId, deliveryStatus: { not: 'SENT' } },
        data: { deliveryStatus: 'FAILED' },
      }),
    );
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
  }

  /** Graph send strictly outside any TX, then record the external id in a short TX. */
  async function deliver(
    tenantId: string,
    conversationId: string,
    row: TurnRow,
    connection: ActiveMetaConnection,
    recipient: Recipient,
    voice: VoiceReply | null,
    generation: number,
    correlationId: string,
  ): Promise<{ voiceSent: boolean }> {
    let externalMessageId: string;
    try {
      ({ externalMessageId } = await deps.metaProvider.sendTextMessage(
        {
          channelType: recipient.channelType,
          accountId: connection.accountId,
          accessToken: connection.accessToken,
          recipientId: recipient.externalUserId,
          text: row.body,
        },
        AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
      ));
    } catch (err: unknown) {
      await markFailed(tenantId, conversationId, row.id);
      if (err instanceof MetaProviderError) {
        logger.warn(
          { tenantId, conversationId, correlationId, err: err.toLog() },
          'ai reply send failed',
        );
        if (!err.retryable) throw new UnrecoverableError(`Meta send failed (${err.kind})`);
      }
      throw err;
    }
    let audioExternalMessageId: string | null = null;
    if (voice !== null) {
      try {
        ({ externalMessageId: audioExternalMessageId } = await deps.metaProvider.sendAudioMessage(
          {
            channelType: recipient.channelType,
            accountId: connection.accountId,
            accessToken: connection.accessToken,
            recipientId: recipient.externalUserId,
            audioBuffer: voice.audioBuffer,
            mimeType: voice.mimeType,
          },
          AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
        ));
      } catch (err: unknown) {
        if (!(err instanceof MetaProviderError)) throw err;
        // The text reply already went out: the voice note is best-effort.
        logger.warn(
          { tenantId, conversationId, correlationId, err: err.toLog() },
          'voice reply send failed',
        );
      }
    }
    await withTenantContext(tenantId, async (tx) => {
      const sent = await tx.message.update({
        where: { id: row.id },
        data: {
          externalMessageId,
          deliveryStatus: 'SENT',
          ...(audioExternalMessageId !== null && {
            mediaMetadata: { debounceTurn: generation, audioExternalMessageId },
          }),
        },
        select: { createdAt: true },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: sent.createdAt },
      });
    });
    return { voiceSent: audioExternalMessageId !== null };
  }

  async function notifyManagers(
    tenantId: string,
    conversationId: string,
    recipient: Recipient,
    correlationId: string,
  ): Promise<void> {
    if (deps.emailProvider === undefined) return;
    const { emailProvider } = deps;
    const notice = await withTenantContext(tenantId, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true, defaultLanguage: true },
      });
      const managers = await tx.tenantMember.findMany({
        where: { tenantId, role: { in: ['OWNER', 'ADMIN'] }, user: { isActive: true } },
        select: { user: { select: { email: true } } },
      });
      return { tenant, recipients: [...new Set(managers.map((m) => m.user.email))] };
    });
    if (notice.recipients.length === 0) return;
    const email = handoffManagerEmail(notice.tenant.defaultLanguage === 'hy' ? 'hy' : 'en', {
      businessName: notice.tenant.name,
      customerName: recipient.displayName ?? '—',
      channel: recipient.channelType,
      inboxUrl: new URL(`/inbox?conversation=${conversationId}`, deps.webOrigin).toString(),
    });
    const results = await Promise.allSettled(
      notice.recipients.map((to) => emailProvider.send({ to, ...email })),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    logger[failed > 0 ? 'warn' : 'info'](
      { tenantId, conversationId, failed, total: results.length, correlationId },
      'handoff manager notification',
    );
  }

  /** OWNER / ADMIN quota email (best-effort, strictly outside any TX, never throws). */
  async function sendQuotaAlert(
    tenantId: string,
    level: QuotaAlertLevel,
    usage: { used: number; limit: number },
    correlationId: string,
  ): Promise<void> {
    if (deps.emailProvider === undefined) return;
    const { emailProvider } = deps;
    try {
      const notice = await withTenantContext(tenantId, async (tx) => {
        const tenant = await tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { name: true, defaultLanguage: true },
        });
        const managers = await tx.tenantMember.findMany({
          where: { tenantId, role: { in: ['OWNER', 'ADMIN'] }, user: { isActive: true } },
          select: { user: { select: { email: true } } },
        });
        return { tenant, recipients: [...new Set(managers.map((m) => m.user.email))] };
      });
      const email = quotaAlertEmail(notice.tenant.defaultLanguage === 'hy' ? 'hy' : 'en', level, {
        businessName: notice.tenant.name,
        used: usage.used,
        limit: usage.limit,
        billingUrl: new URL('/billing', deps.webOrigin).toString(),
      });
      const results = await Promise.allSettled(
        notice.recipients.map((to) => emailProvider.send({ to, ...email })),
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      logger[failed > 0 ? 'warn' : 'info'](
        { tenantId, level, failed, total: results.length, correlationId },
        'quota alert notification',
      );
    } catch (err: unknown) {
      logger.warn({ err, tenantId, level, correlationId }, 'quota alert notification failed');
    }
  }

  async function persistFailureNote(
    tenantId: string,
    conversationId: string,
    correlationId: string,
  ): Promise<void> {
    await withTenantContext(tenantId, async (tx) => {
      const note = await tx.message.create({
        data: {
          tenantId,
          conversationId,
          senderType: 'SYSTEM',
          body: PROVIDER_FAILURE_NOTE,
          correlationId,
          deliveryStatus: 'FAILED',
        },
        select: { createdAt: true },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: note.createdAt },
      });
    });
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
  }

  async function run(
    payload: DebounceJobPayload,
    messageIds: readonly string[],
    finalAttempt: boolean,
  ): Promise<DebouncedReplyOutcome> {
    const { tenantId, conversationId, generation, correlationId } = payload;
    const current = now();

    // TX1 (short): guards + context.
    const loaded = await withTenantContext(tenantId, async (tx) => {
      const conv = await tx.conversation.findFirst({
        where: { id: conversationId, isSandbox: false },
        select: {
          mode: true,
          contactId: true,
          channelConnectionId: true,
          contact: { select: { channelType: true, externalUserId: true, displayName: true } },
        },
      });
      if (conv === null || !isMetaChannel(conv.contact.channelType)) {
        return { kind: 'not_found' as const };
      }
      if (conv.mode !== 'AI') return { kind: 'human' as const };
      const recipient: Recipient = {
        channelType: conv.contact.channelType,
        externalUserId: conv.contact.externalUserId,
        displayName: conv.contact.displayName,
      };
      const connection =
        (conv.channelConnectionId === null
          ? null
          : await loadActiveMetaConnection(
              tx,
              deps.cipher,
              recipient.channelType,
              conv.channelConnectionId,
            )) ?? (await loadActiveMetaConnection(tx, deps.cipher, recipient.channelType));
      const prior = await tx.message.findFirst({
        where: {
          conversationId,
          senderType: 'AI',
          mediaMetadata: { path: ['debounceTurn'], equals: generation },
        },
        select: { id: true, body: true, deliveryStatus: true },
      });
      if (prior !== null) return { kind: 'resume' as const, prior, recipient, connection };

      // Plan gate (single source of truth: quota.service). Paused AI never hides
      // the customer's message: it stays in the Inbox for a human reply.
      const allowance = await checkAiReplyAllowance(tx, tenantId, current);
      const alertLevel =
        allowance.reason !== 'subscription_inactive' &&
        allowance.alert !== null &&
        (await claimQuotaAlert(tx, tenantId, allowance.alert, allowance.period))
          ? allowance.alert
          : null;
      if (!allowance.allowed) {
        await writeAudit(tx, {
          tenantId,
          actorUserId: null,
          action: 'conversation.ai_reply.paused',
          resourceType: 'conversation',
          resourceId: conversationId,
          metadata: {
            reason: allowance.reason ?? 'quota_exceeded',
            plan: allowance.plan,
            status: allowance.status,
            used: allowance.used,
            limit: allowance.limit,
          },
          correlationId,
        });
        return { kind: 'paused' as const, allowance, alertLevel };
      }
      const batch = await tx.message.findMany({
        where: { id: { in: [...messageIds] }, conversationId, senderType: 'CUSTOMER' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          body: true,
          contentType: true,
          mediaStorageKey: true,
          mediaMimeType: true,
          mediaTranscript: true,
          createdAt: true,
        },
      });
      try {
        const ctx = await loadTurnContext(tx, {
          tenantId,
          conversationId,
          contactId: conv.contactId,
          now: current,
          excludeMessageIds: messageIds,
        });
        return { kind: 'fresh' as const, ctx, batch, recipient, connection, allowance, alertLevel };
      } catch (err: unknown) {
        if (err instanceof TokenBudgetExceededError) return { kind: 'budget' as const };
        throw err;
      }
    });

    if (loaded.kind === 'not_found') return { status: 'not_found' };
    if (loaded.kind === 'human') return { status: 'skipped_human' };
    if (loaded.kind === 'paused') {
      const { allowance, alertLevel } = loaded;
      logger.info(
        { tenantId, conversationId, correlationId, reason: allowance.reason },
        'ai reply paused by plan gate',
      );
      if (alertLevel !== null) {
        await sendQuotaAlert(tenantId, alertLevel, allowance, correlationId);
      }
      return {
        status:
          allowance.reason === 'subscription_inactive'
            ? 'subscription_inactive'
            : 'quota_exhausted',
      };
    }
    if (loaded.kind === 'budget') {
      logger.warn(
        { tenantId, conversationId, correlationId },
        'token budget exhausted; ai reply skipped',
      );
      return { status: 'budget_exhausted' };
    }
    if (loaded.connection === null) {
      logger.warn(
        { tenantId, conversationId, correlationId },
        'no connected meta channel; ai reply skipped',
      );
      return { status: 'no_channel' };
    }
    const { connection, recipient } = loaded;

    if (loaded.kind === 'resume') {
      // Retry after a failed / interrupted send: resend the stored reply (no second LLM call).
      if (loaded.prior.deliveryStatus === 'SENT') return { status: 'already_sent' };
      await deliver(
        tenantId,
        conversationId,
        loaded.prior,
        connection,
        recipient,
        null,
        generation,
        correlationId,
      );
      await deps.publisher.publish(tenantId, 'message.created', conversationId);
      return {
        status: 'sent',
        handoff: false,
        voice: false,
        batched: messageIds.length,
        resumed: true,
      };
    }

    const { ctx, batch, allowance } = loaded;
    if (loaded.alertLevel !== null) {
      await sendQuotaAlert(tenantId, loaded.alertLevel, allowance, correlationId);
    }
    const last = batch.at(-1);
    if (last === undefined) return { status: 'empty' };

    // Phase 2 (no TX): media understanding, LLM with tools, optional TTS.
    const understood = await understandBatch(tenantId, ctx, batch, correlationId);
    const handoff = createHandoffToolset();
    const channel: ChannelBookingMode = {
      mode: 'live',
      calendarConnected: (await deps.calendarService.getActiveConnection(tenantId)) !== null,
    };
    const tools = combineToolsets(
      engine.bookingToolset({
        tenantId,
        ctx,
        conversationId,
        messageId: last.id,
        correlationId,
        channel,
      }),
      handoff,
    );
    let result: Awaited<ReturnType<AiTurnEngine['generate']>>;
    try {
      result = await engine.generate(
        tenantId,
        ctx,
        understood.mediaOnlyKind === null
          ? { contentType: 'TEXT', body: understood.text }
          : { contentType: understood.mediaOnlyKind, body: '' },
        correlationId,
        tools,
        {
          humanHandoffAvailable: true,
          calendarLeadCaptureMode: isCalendarLeadCaptureMode(channel),
          // Same gate as `synthesizeVoice` below: WhatsApp + VIP voice allowance + switch on.
          voiceReplyActive:
            recipient.channelType === 'WHATSAPP' &&
            allowance.voiceAllowed &&
            ctx.config.voiceReplyEnabled,
        },
      );
    } catch (err: unknown) {
      if (err instanceof LlmProviderError) {
        logger.error(
          {
            tenantId,
            conversationId,
            correlationId,
            err: { kind: err.kind, httpStatus: err.httpStatus },
          },
          'omnichannel llm generation failed',
        );
        if (finalAttempt) await persistFailureNote(tenantId, conversationId, correlationId);
      }
      throw err;
    }
    const replyText = replyTextOf(result);
    // Live voice replies: WhatsApp + VIP plan under its monthly voice cap
    // (`voiceReplyEnabled` is still checked by the engine).
    const voice =
      recipient.channelType === 'WHATSAPP' && allowance.voiceAllowed
        ? await engine.synthesizeVoice(
            tenantId,
            ctx,
            replyText,
            detectedLanguageOf(result),
            false,
            correlationId,
          )
        : null;
    const mediaUsage = voice === null ? understood.usage : [...understood.usage, voice.usage];
    const handoffRequest = handoff.requested();

    // TX2 (short): re-check the mode, persist transcripts, the reply (QUEUED) and usage.
    const row = await withTenantContext(tenantId, async (tx) => {
      const conv = await tx.conversation.findFirst({
        where: { id: conversationId },
        select: { mode: true },
      });
      if (conv?.mode !== 'AI') return null;
      for (const [id, transcript] of understood.transcripts) {
        await tx.message.update({ where: { id }, data: { mediaTranscript: transcript } });
      }
      const message = await tx.message.create({
        data: {
          tenantId,
          conversationId,
          senderType: 'AI',
          body: replyText,
          isAfterHours: ctx.afterHours,
          correlationId,
          deliveryStatus: 'QUEUED',
          mediaMetadata: { debounceTurn: generation },
          ...(voice !== null && {
            isVoiceReply: true,
            mediaStorageKey: voice.storageKey,
            mediaMimeType: voice.mimeType,
          }),
        },
        select: { id: true, body: true },
      });
      await persistUsage(tx, { tenantId, conversationId, result, mediaUsage, correlationId });
      if (handoffRequest !== null) {
        await tx.conversation.update({
          where: { id: conversationId },
          data: onPermanentHandover(AI_ESCALATION_REASON, now()),
        });
        await writeAudit(tx, {
          tenantId,
          actorUserId: null,
          action: 'conversation.handoff.ai_escalation',
          resourceType: 'conversation',
          resourceId: conversationId,
          metadata: { channel: recipient.channelType },
          correlationId,
        });
      }
      return message;
    });
    if (row === null) {
      // A human took over while the AI was thinking: stay silent.
      if (voice !== null) {
        try {
          await deps.storage.deleteObject(voice.storageKey);
        } catch (err: unknown) {
          logger.warn({ err, correlationId }, 'failed to delete unused voice reply');
        }
      }
      return { status: 'skipped_human' };
    }

    const { voiceSent } = await deliver(
      tenantId,
      conversationId,
      row,
      connection,
      recipient,
      voice,
      generation,
      correlationId,
    );

    if (handoffRequest === null) {
      const bookingAction = tools.lastAction();
      await engine.maybeScheduleFollowUp({
        tenantId,
        conversationId,
        ctx,
        trigger: { id: last.id, createdAt: last.createdAt },
        customerText: understood.intentText,
        booked: bookingAction?.action === 'booked' || bookingAction?.action === 'rescheduled',
        correlationId,
      });
    } else {
      try {
        await notifyManagers(tenantId, conversationId, recipient, correlationId);
      } catch (err: unknown) {
        logger.warn(
          { err, tenantId, conversationId, correlationId },
          'handoff notification failed',
        );
      }
      await cancelAiResumeSafely(deps.aiResume, logger, {
        tenantId,
        conversationId,
        correlationId,
      });
      await deps.publisher.publish(tenantId, 'conversation.updated', conversationId);
    }
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
    return {
      status: 'sent',
      handoff: handoffRequest !== null,
      voice: voiceSent,
      batched: batch.length,
      resumed: false,
    };
  }

  return {
    async process(
      payload: DebounceJobPayload,
      options: { finalAttempt: boolean } = { finalAttempt: true },
    ): Promise<DebouncedReplyOutcome> {
      const { tenantId, conversationId, generation } = payload;
      const drained = await deps.debounce.drain(tenantId, conversationId, generation);
      if (drained.status !== 'ready') return { status: drained.status };
      try {
        const outcome = await run(payload, drained.messageIds, options.finalAttempt);
        await deps.debounce.ack(tenantId, conversationId, generation);
        return outcome;
      } catch (err: unknown) {
        // Keep the inflight ids for the BullMQ retry; drop them once retries are over.
        if (options.finalAttempt || err instanceof UnrecoverableError) {
          await deps.debounce.ack(tenantId, conversationId, generation);
        }
        throw err;
      }
    },
  };
}

export type DebouncedReplyProcessor = ReturnType<typeof createDebouncedReplyProcessor>;

export interface DebouncedReplyWorker {
  worker: Worker<DebounceJobPayload, DebouncedReplyOutcome>;
  close(): Promise<void>;
}

export function createDebouncedReplyWorker(deps: {
  connection: Redis;
  prefix: string;
  processor: DebouncedReplyProcessor;
  logger: Logger;
  concurrency?: number;
}): DebouncedReplyWorker {
  const handler = async (
    job: Job<unknown, DebouncedReplyOutcome>,
  ): Promise<DebouncedReplyOutcome> => {
    const parsed = DebounceJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: AI_REPLY_DEBOUNCE_QUEUE }, 'invalid ai reply job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const attempts = job.opts.attempts ?? 1;
    const outcome = await deps.processor.process(parsed.data, {
      finalAttempt: job.attemptsMade + 1 >= attempts,
    });
    deps.logger.info(
      {
        jobId: job.id,
        conversationId: parsed.data.conversationId,
        generation: parsed.data.generation,
        correlationId: parsed.data.correlationId,
        outcome,
      },
      'ai reply job processed',
    );
    return outcome;
  };
  const worker = new Worker<DebounceJobPayload, DebouncedReplyOutcome>(
    AI_REPLY_DEBOUNCE_QUEUE,
    handler,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 5 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'ai reply worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
