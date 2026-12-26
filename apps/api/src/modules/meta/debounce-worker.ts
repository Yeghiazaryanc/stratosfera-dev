import { randomUUID } from 'node:crypto';
import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AI_REPLY_DEBOUNCE_QUEUE,
  type AiTurnKind,
  type BookingActionTelemetry,
  type DebounceJobPayload,
  DebounceJobPayloadSchema,
  type MessageContentType,
  type MetaChannelType,
} from '@stratosfera/shared';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { type KeyedGate, createKeyedGate } from '../../lib/keyed-gate';
import type { Logger } from '../../lib/logger';
import { STEP_ASIDE_DELAY_MS, stepAsideDelayMs } from '../../lib/step-aside';
import type { ObjectStorage } from '../../lib/storage/object-storage';
import type { TokenCipher } from '../../lib/token-crypto';
import { LlmProviderError } from '../ai/llm-provider';
import { MediaProviderError } from '../ai/media-provider';
import {
  type AiReplyAllowance,
  type QuotaAlertLevel,
  checkAiReplyAllowance,
  claimQuotaAlert,
} from '../billing/quota.service';
import type { BookingToolset } from '../bookings/booking-tools';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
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
import { handoffManagerEmail, quotaAlertEmail } from '../notifications/email-messages';
import type { EmailProvider } from '../notifications/email-provider';
import { loadManagerNotice } from '../notifications/manager-recipients';
import { writeAudit } from '../shared/audit';
import {
  AI_TURN_MAX_MESSAGES,
  type AiTurn,
  type TurnState,
  acquireLease,
  cancelReadyTurns,
  deferPendingTurn,
  findOpenTurnsBefore,
  findTurn,
  holdPendingFor,
  lockTurnState,
  markMediaSkipped,
  markSendAttempted,
  markSent,
  releaseLease,
  renewLease,
  settleGeneration,
  transitionTurn,
} from './ai-turn-store';
import { type MediaCandidate, selectMedia } from './media-selection';
import { type ActiveMetaConnection, loadActiveMetaConnection } from './meta-credentials';
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from './meta-provider';

type Tx = Prisma.TransactionClient;

export const AI_ESCALATION_REASON = 'ai_escalation';
/** Stable log field for alerting: a reply may or may not have reached the customer. */
export const AMBIGUOUS_SEND_ALERT = 'ambiguous_send';
/** Ceiling for reading a stored inbound media object back for Vision / STT. */
const MEDIA_READ_MAX_BYTES = 12 * 1024 * 1024;
export const PROVIDER_FAILURE_NOTE =
  'AI reply could not be generated. The customer is waiting — please reply manually.';

/**
 * How long a job steps aside (plus up to 40% jitter) when another worker holds the
 * conversation or no media slot is free.
 */
export const BUSY_RETRY_DELAY_MS = STEP_ASIDE_DELAY_MS;
/**
 * 200-280 s in total: outlasts the 120 s lease of a crashed worker and the 30-60 s
 * a media turn normally waits; then the sweeper takes over.
 */
export const BUSY_MAX_DELAYS = 40;
/**
 * Replies that still have files to open, of 5 reply slots. At least 2 slots stay
 * free for text, and one workspace cannot take all the media slots.
 */
export const MEDIA_TURNS_PER_TENANT = 2;
export const MEDIA_TURNS_TOTAL = 3;
/** Older booking confirmations one run may send first; the rest waits like a busy job. */
export const MAX_FLUSHES_PER_RUN = 3;

export interface DebouncedReplyDeps {
  engine: AiTurnEngine;
  /** Live booking needs a connected calendar; otherwise Safe Lead-Capture Mode. */
  calendarService: Pick<CalendarConnectionService, 'getActiveConnection'>;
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
  /** Slots for replies that open photos or voice notes (default: the caps above). */
  mediaGate?: KeyedGate;
}

export type DebouncedReplyOutcome =
  /** Not this turn's business (any more), or nothing to answer. */
  | { status: 'superseded' | 'empty' | 'not_found' | 'skipped_human' | 'budget_exhausted' }
  /** Plan quota / subscription gate: the customer message stays in the Inbox for humans. */
  | { status: 'quota_exhausted' | 'subscription_inactive' }
  | { status: 'no_channel' | 'already_sent' | 'already_settled' }
  /** Conversation owned by another worker, or no media slot: try again shortly (no attempt consumed). */
  | { status: 'busy' }
  /** The lease expired mid-turn; the pending turn stays for the sweeper. */
  | { status: 'lease_lost' }
  /** The outcome of an earlier send is unknown: never resent. */
  | { status: 'ambiguous_send' }
  /** The customer reply was settled before; only the owed manager alert went out. */
  | { status: 'alert_sent' }
  | { status: 'sent'; handoff: boolean; voice: boolean; batched: number; resumed: boolean };

interface BatchMessage extends MediaCandidate {
  body: string;
  createdAt: Date;
}

interface Recipient {
  channelType: MetaChannelType;
  externalUserId: string;
  displayName: string | null;
}

/** Identity of the turn being processed and the lease that protects it. */
interface TurnRef {
  tenantId: string;
  conversationId: string;
  generation: number;
  correlationId: string;
  leaseToken: string;
}

/** A stored reply that may still have to be sent. */
interface StoredTurn {
  kind: AiTurnKind;
  messageId: string;
  text: string;
  managerAlertSent: boolean;
}

type AbortReason = 'superseded' | 'skipped_human' | 'lease_lost';

/** Unwinds a turn that lost its right to act; nothing was sent. */
class TurnAbortedError extends Error {
  constructor(readonly reason: AbortReason) {
    super(`AI turn aborted (${reason})`);
    this.name = 'TurnAbortedError';
  }
}

type Claim =
  | { kind: 'done'; outcome: DebouncedReplyOutcome }
  | { kind: 'paused'; allowance: AiReplyAllowance; alertLevel: QuotaAlertLevel | null }
  | { kind: 'alert_only'; recipient: Recipient }
  | { kind: 'resume'; turn: StoredTurn; recipient: Recipient; connection: ActiveMetaConnection }
  /** An older unsent booking confirmation has to go out before this turn. */
  | {
      kind: 'flush';
      generation: number;
      turn: StoredTurn;
      recipient: Recipient;
      connection: ActiveMetaConnection;
    }
  | {
      kind: 'fresh';
      ctx: TurnContext;
      batch: BatchMessage[];
      /** Ids of the files this turn opens; other unread files are only mentioned. */
      mediaToOpen: ReadonlySet<string>;
      recipient: Recipient;
      connection: ActiveMetaConnection;
      allowance: AiReplyAllowance;
      alertLevel: QuotaAlertLevel | null;
      /** Frees the media slot (does nothing when the turn has no files to open). */
      releaseMedia: () => void;
    };

/** What a claim changed in the thread; reported only after its TX committed. */
interface ClaimEffects {
  ambiguous: number[];
  draftRemoved: boolean;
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

function skippedNote(count: number): string {
  const files = count === 1 ? '1 more file' : `${String(count)} more files`;
  return `[The customer also sent ${files} (photos or voice messages) that you have not seen, because too many arrived at once. If they may matter, ask the customer to describe them or to send the important one again]`;
}

/** Tools that write; everything else is a read. */
const WRITING_TOOLS: readonly string[] = [
  'book_appointment',
  'book_combo_appointment',
  'reschedule_appointment',
  'cancel_appointment',
  'join_waitlist',
];
const BOOKING_CHANGES: readonly BookingActionTelemetry['action'][] = [
  'booked',
  'combo_booked',
  'rescheduled',
  'cancelled',
];

/** Re-checks the turn before every writing tool and remembers whether a booking changed. */
function guardWritingTools(
  tools: BookingToolset,
  beforeWrite: () => Promise<void>,
): BookingToolset & { changedBooking(): boolean } {
  let changed = false;
  return {
    definitions: tools.definitions,
    async execute(name, rawArgs) {
      if (WRITING_TOOLS.includes(name)) await beforeWrite();
      const previous = tools.lastAction();
      const result = await tools.execute(name, rawArgs);
      const action = tools.lastAction();
      if (action !== undefined && action !== previous && BOOKING_CHANGES.includes(action.action)) {
        changed = true;
      }
      return result;
    },
    lastAction: () => tools.lastAction(),
    changedBooking: () => changed,
  };
}

/**
 * One AI turn: claim (lease) → think → persist → manager alert → fence → send →
 * record. Every database step is its own short tenant TX; no transaction or row
 * lock is ever held across an LLM, email or Graph call.
 */
export function createDebouncedReplyProcessor(deps: DebouncedReplyDeps) {
  const { engine, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const mediaGate =
    deps.mediaGate ?? createKeyedGate({ perKey: MEDIA_TURNS_PER_TENANT, total: MEDIA_TURNS_TOTAL });

  function reportAmbiguous(ref: Omit<TurnRef, 'leaseToken'>, generation: number): void {
    logger.error(
      {
        alert: AMBIGUOUS_SEND_ALERT,
        tenantId: ref.tenantId,
        conversationId: ref.conversationId,
        generation,
        correlationId: ref.correlationId,
      },
      'ai reply send outcome unknown; not resending',
    );
  }

  /**
   * Renews the lease between two slow steps and stops a turn that a human took
   * over or (unless it already changed a booking) a newer message replaced.
   */
  async function checkpoint(ref: TurnRef, changedBooking: boolean): Promise<void> {
    const { tenantId, conversationId } = ref;
    const reason = await withTenantContext(tenantId, async (tx): Promise<AbortReason | null> => {
      const lease = await renewLease(tx, conversationId, ref.leaseToken);
      if (lease === null) {
        const conv = await tx.conversation.findFirst({
          where: { id: conversationId },
          select: { mode: true },
        });
        return conv?.mode === 'HUMAN' ? 'skipped_human' : 'lease_lost';
      }
      if (lease.mode !== 'AI') return 'skipped_human';
      return !changedBooking && lease.generation > ref.generation ? 'superseded' : null;
    });
    if (reason !== null) throw new TurnAbortedError(reason);
  }

  /** Vision / STT for buffered media, strictly outside any TX. */
  async function understandBatch(
    ref: TurnRef,
    ctx: TurnContext,
    batch: readonly BatchMessage[],
    mediaToOpen: ReadonlySet<string>,
  ): Promise<{ text: string; intentText: string; mediaOnlyKind: MessageContentType | null }> {
    const { tenantId, conversationId, correlationId } = ref;
    const parts: string[] = [];
    const intents: string[] = [];
    let skipped = 0;
    let mediaOnlyKind: MessageContentType | null = null;
    for (const m of batch) {
      if (m.contentType !== 'IMAGE' && m.contentType !== 'AUDIO') {
        parts.push(m.body);
        intents.push(m.body);
        continue;
      }
      if (m.mediaTranscript !== null) {
        // Already understood on an earlier attempt or by a superseded turn.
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
      if (!mediaToOpen.has(m.id)) {
        skipped += 1;
        parts.push(m.body);
        intents.push(m.body);
        continue;
      }
      await checkpoint(ref, false);
      try {
        const key = m.mediaStorageKey;
        const ext = key.slice(key.lastIndexOf('.') + 1);
        const understood = await engine.understandMedia(
          ctx,
          {
            kind: m.contentType,
            load: async () => {
              // Other replies' files may have come first: renew the lease again.
              await checkpoint(ref, false);
              return deps.storage.getObjectBuffer(key, MEDIA_READ_MAX_BYTES);
            },
            mimeType: m.mediaMimeType,
            filename: `voice-note.${ext}`,
          },
          m.body,
        );
        parts.push(understood.llmText);
        intents.push(understood.intentText);
        // Saved right away: the cost is real and the next turn can reuse the
        // transcript even if this one is superseded.
        await withTenantContext(tenantId, async (tx) => {
          await tx.message.update({
            where: { id: m.id },
            data: { mediaTranscript: understood.summary },
          });
          await persistUsage(tx, {
            tenantId,
            conversationId,
            result: null,
            mediaUsage: understood.usage,
            correlationId,
          });
        });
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
    if (skipped > 0) parts.push(skippedNote(skipped));
    const text = parts.filter((p) => p.trim() !== '').join('\n');
    return {
      text,
      intentText: intents.filter((p) => p.trim() !== '').join('\n'),
      mediaOnlyKind: text === '' ? mediaOnlyKind : null,
    };
  }

  /**
   * Handoff email to OWNER / ADMIN, one idempotency key per recipient so that a
   * retry never mails anyone twice. Never throws; `false` means it is still owed.
   */
  async function alertManagers(ref: TurnRef, recipient: Recipient): Promise<boolean> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    try {
      if (deps.emailProvider !== undefined) {
        const { emailProvider } = deps;
        const notice = await withTenantContext(tenantId, (tx) => loadManagerNotice(tx, tenantId));
        const email = handoffManagerEmail(notice.locale, {
          businessName: notice.businessName,
          customerName: recipient.displayName ?? '—',
          channel: recipient.channelType,
          inboxUrl: new URL(`/inbox?conversation=${conversationId}`, deps.webOrigin).toString(),
        });
        const results = await Promise.allSettled(
          notice.recipients.map((r) =>
            emailProvider.send({
              to: r.email,
              ...email,
              idempotencyKey: `handoff-${conversationId}-${String(generation)}-${r.userId}`,
            }),
          ),
        );
        const failed = results.filter((r) => r.status === 'rejected').length;
        logger[failed > 0 ? 'warn' : 'info'](
          { tenantId, conversationId, failed, total: results.length, correlationId },
          'handoff manager notification',
        );
        if (failed > 0) return false;
      }
      await withTenantContext(tenantId, (tx) =>
        tx.aiReplyTurn.update({
          where: { conversationId_generation: { conversationId, generation } },
          data: { managerAlertSentAt: now() },
        }),
      );
      return true;
    } catch (err: unknown) {
      logger.warn({ err, tenantId, conversationId, correlationId }, 'handoff notification failed');
      return false;
    }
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
      const notice = await withTenantContext(tenantId, (tx) => loadManagerNotice(tx, tenantId));
      const email = quotaAlertEmail(notice.locale, level, {
        businessName: notice.businessName,
        used: usage.used,
        limit: usage.limit,
        billingUrl: new URL('/billing', deps.webOrigin).toString(),
      });
      const results = await Promise.allSettled(
        notice.recipients.map((r) => emailProvider.send({ to: r.email, ...email })),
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

  /** The LLM failed for good: staff must answer, the turn is over. */
  async function persistFailureNote(ref: TurnRef): Promise<void> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    await withTenantContext(tenantId, async (tx) => {
      await lockTurnState(tx, conversationId);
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
      await settleGeneration(tx, conversationId, generation);
    });
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
  }

  /** What to do with a turn that already has a stored reply (runs under the row lock). */
  async function claimExisting(
    tx: Tx,
    ref: TurnRef,
    turn: AiTurn,
    state: TurnState,
    target: { recipient: Recipient; connection: ActiveMetaConnection | null },
    effects: ClaimEffects,
  ): Promise<Claim> {
    const { conversationId, generation } = ref;
    const alertOwed = turn.kind === 'escalation' && turn.managerAlertSentAt === null;
    const done = (status: 'already_sent' | 'already_settled'): Claim => ({
      kind: 'done',
      outcome: { status },
    });

    switch (turn.status) {
      case 'CANCELLED':
        // Superseded or fenced: a newer turn (if any) answers its messages, so they
        // are only settled when nothing newer is pending.
        if (state.pending === generation) await settleGeneration(tx, conversationId, generation);
        return done('already_settled');
      case 'SENT':
      case 'FAILED':
      case 'AMBIGUOUS': {
        if (!alertOwed) {
          await settleGeneration(tx, conversationId, generation);
          return done(turn.status === 'SENT' ? 'already_sent' : 'already_settled');
        }
        if (state.leaseActive) return { kind: 'done', outcome: { status: 'busy' } };
        await acquireLease(tx, conversationId, ref.leaseToken);
        return { kind: 'alert_only', recipient: target.recipient };
      }
      case 'SEND_ATTEMPTED': {
        // The lease holder may still be waiting for Meta's answer.
        if (state.leaseActive) return { kind: 'done', outcome: { status: 'busy' } };
        await transitionTurn(tx, conversationId, turn, ['SEND_ATTEMPTED'], 'AMBIGUOUS');
        await settleGeneration(tx, conversationId, generation, { keepPending: alertOwed });
        effects.ambiguous.push(generation);
        return { kind: 'done', outcome: { status: 'ambiguous_send' } };
      }
      case 'READY': {
        if (state.leaseActive) return { kind: 'done', outcome: { status: 'busy' } };
        if (turn.kind === 'reply' && generation < state.generation) {
          // The newer turn answers these messages too: do not mark them answered.
          effects.draftRemoved = await cancelReadyTurns(tx, conversationId, { generation });
          return { kind: 'done', outcome: { status: 'superseded' } };
        }
        if (turn.kind !== 'escalation' && state.mode !== 'AI') {
          effects.draftRemoved = await cancelReadyTurns(tx, conversationId, { generation });
          await settleGeneration(tx, conversationId, generation);
          return { kind: 'done', outcome: { status: 'skipped_human' } };
        }
        const message =
          turn.messageId === null
            ? null
            : await tx.message.findUnique({
                where: { id: turn.messageId },
                select: { id: true, body: true },
              });
        if (target.connection === null || message === null) {
          await transitionTurn(tx, conversationId, turn, ['READY'], 'FAILED');
          await settleGeneration(tx, conversationId, generation, { keepPending: alertOwed });
          return { kind: 'done', outcome: { status: 'no_channel' } };
        }
        await acquireLease(tx, conversationId, ref.leaseToken);
        return {
          kind: 'resume',
          turn: {
            kind: turn.kind,
            messageId: message.id,
            text: message.body,
            managerAlertSent: turn.managerAlertSentAt !== null,
          },
          recipient: target.recipient,
          connection: target.connection,
        };
      }
    }
  }

  /** Short TX: decides what this job may do and takes the conversation's lease. */
  async function claim(ref: TurnRef): Promise<Claim> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    const current = now();
    const effects: ClaimEffects = { ambiguous: [], draftRemoved: false };
    const slot: { release: (() => void) | null } = { release: null };
    const claimTx = withTenantContext(tenantId, async (tx): Promise<Claim> => {
      const done = (outcome: DebouncedReplyOutcome): Claim => ({ kind: 'done', outcome });
      const state = await lockTurnState(tx, conversationId);
      const conv = await tx.conversation.findFirst({
        where: { id: conversationId, isSandbox: false },
        select: {
          contactId: true,
          channelConnectionId: true,
          contact: { select: { channelType: true, externalUserId: true, displayName: true } },
        },
      });
      if (state === null || conv === null || !isMetaChannel(conv.contact.channelType)) {
        return done({ status: 'not_found' });
      }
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

      // A stored reply is resumed, never regenerated, and is checked before the
      // mode: an escalation already switched the conversation to HUMAN itself.
      const existing = await findTurn(tx, conversationId, generation);
      if (existing !== null) {
        return claimExisting(tx, ref, existing, state, { recipient, connection }, effects);
      }

      if (generation < state.generation || generation <= state.answered) {
        return done({ status: 'superseded' });
      }
      if (state.mode !== 'AI') {
        await settleGeneration(tx, conversationId, generation);
        return done({ status: 'skipped_human' });
      }
      if (state.leaseActive) return done({ status: 'busy' });

      let { answered } = state;
      for (const open of await findOpenTurnsBefore(tx, conversationId, generation)) {
        if (open.status === 'SEND_ATTEMPTED') {
          // Its worker died mid-send (no active lease): same rule as for its own retry.
          await transitionTurn(tx, conversationId, open, ['SEND_ATTEMPTED'], 'AMBIGUOUS');
          await settleGeneration(tx, conversationId, open.generation);
          answered = Math.max(answered, open.generation);
          effects.ambiguous.push(open.generation);
        } else if (open.kind === 'booking') {
          // The booking already changed: its confirmation goes out first, and its
          // request must never be answered (and booked) a second time.
          const draft =
            open.messageId === null
              ? null
              : await tx.message.findUnique({
                  where: { id: open.messageId },
                  select: { id: true, body: true },
                });
          if (connection !== null && draft !== null) {
            await acquireLease(tx, conversationId, ref.leaseToken);
            return {
              kind: 'flush',
              generation: open.generation,
              turn: {
                kind: open.kind,
                messageId: draft.id,
                text: draft.body,
                managerAlertSent: false,
              },
              recipient,
              connection,
            };
          }
          await transitionTurn(tx, conversationId, open, ['READY'], 'FAILED');
          await settleGeneration(tx, conversationId, open.generation);
          answered = Math.max(answered, open.generation);
        }
      }
      // Whatever is still unsent is answered by this turn instead.
      effects.draftRemoved = await cancelReadyTurns(tx, conversationId, { before: generation });

      // Plan gate (single source of truth: quota.service). Paused AI never hides
      // the customer's message: it stays in the Inbox for a human reply.
      const allowance = await checkAiReplyAllowance(tx, tenantId, current);
      // Once a month: claim it only on a path that also sends the email.
      const claimAlert = async (): Promise<QuotaAlertLevel | null> =>
        allowance.reason !== 'subscription_inactive' &&
        allowance.alert !== null &&
        (await claimQuotaAlert(tx, tenantId, allowance.alert, allowance.period))
          ? allowance.alert
          : null;
      if (!allowance.allowed) {
        const alertLevel = await claimAlert();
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
        await settleGeneration(tx, conversationId, generation);
        return { kind: 'paused', allowance, alertLevel };
      }
      const batch = await tx.message.findMany({
        where: {
          conversationId,
          senderType: 'CUSTOMER',
          aiGeneration: { gt: answered, lte: generation },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: AI_TURN_MAX_MESSAGES,
        select: {
          id: true,
          body: true,
          contentType: true,
          mediaStorageKey: true,
          mediaMimeType: true,
          mediaTranscript: true,
          mediaMetadata: true,
          createdAt: true,
        },
      });
      batch.reverse();
      if (batch.length === 0) {
        await settleGeneration(tx, conversationId, generation);
        return done({ status: 'empty' });
      }
      if (connection === null) {
        await settleGeneration(tx, conversationId, generation);
        return done({ status: 'no_channel' });
      }
      const media = selectMedia(batch);
      if (media.open.size > 0) {
        const config = await tx.aiConfig.findUnique({
          where: { tenantId },
          select: { visionEnabled: true },
        });
        // With media understanding switched off nothing is opened: no slot needed.
        if (config?.visionEnabled === true) {
          slot.release = mediaGate.tryAcquire(tenantId);
          if (slot.release === null) {
            await deferPendingTurn(tx, conversationId);
            return done({ status: 'busy' });
          }
          await markMediaSkipped(tx, conversationId, media.skip);
        }
      }
      let ctx: TurnContext;
      try {
        ctx = await loadTurnContext(tx, {
          tenantId,
          conversationId,
          contactId: conv.contactId,
          now: current,
          excludeMessageIds: batch.map((m) => m.id),
        });
      } catch (err: unknown) {
        if (!(err instanceof TokenBudgetExceededError)) throw err;
        await settleGeneration(tx, conversationId, generation);
        return done({ status: 'budget_exhausted' });
      }
      const alertLevel = await claimAlert();
      await acquireLease(tx, conversationId, ref.leaseToken);
      return {
        kind: 'fresh',
        ctx,
        batch,
        mediaToOpen: media.open,
        recipient,
        connection,
        allowance,
        alertLevel,
        releaseMedia: () => slot.release?.(),
      };
    });
    let keepSlot = false;
    try {
      const claimed = await claimTx;
      // After commit: the state change that stops any resend is durable.
      for (const g of effects.ambiguous) reportAmbiguous(ref, g);
      if (effects.draftRemoved || effects.ambiguous.length > 0) {
        await deps.publisher.publish(tenantId, 'message.created', conversationId);
      }
      keepSlot = claimed.kind === 'fresh';
      return claimed;
    } finally {
      if (!keepSlot) slot.release?.();
    }
  }

  /** Short TX right before the Graph call: may this turn still speak? Stores the send intent. */
  function passFence(ref: TurnRef, kind: AiTurnKind): Promise<DebouncedReplyOutcome | null> {
    const { tenantId, conversationId, generation } = ref;
    return withTenantContext(tenantId, async (tx) => {
      const state = await lockTurnState(tx, conversationId);
      if (state === null) return { status: 'not_found' };
      if (!state.leaseActive || state.leaseToken !== ref.leaseToken) {
        return {
          status: state.mode === 'HUMAN' && kind !== 'escalation' ? 'skipped_human' : 'lease_lost',
        };
      }
      if (kind !== 'escalation' && state.mode !== 'AI') {
        await cancelReadyTurns(tx, conversationId, { generation });
        await settleGeneration(tx, conversationId, generation);
        return { status: 'skipped_human' };
      }
      if (kind === 'reply' && state.generation > generation) {
        await cancelReadyTurns(tx, conversationId, { generation });
        return { status: 'superseded' };
      }
      if (!(await markSendAttempted(tx, conversationId, generation))) {
        return { status: 'already_settled' };
      }
      await renewLease(tx, conversationId, ref.leaseToken);
      return null;
    });
  }

  /** Best-effort voice note after the text is SENT: it can never fail or retry the turn. */
  async function sendVoiceNote(
    ref: TurnRef,
    turn: StoredTurn,
    connection: ActiveMetaConnection,
    recipient: Recipient,
    voice: VoiceReply,
  ): Promise<boolean> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    try {
      const lease = await withTenantContext(tenantId, (tx) =>
        renewLease(tx, conversationId, ref.leaseToken),
      );
      // A human took over right after the text went out.
      if (lease === null || (lease.mode !== 'AI' && turn.kind !== 'escalation')) return false;
      const { externalMessageId } = await deps.metaProvider.sendAudioMessage(
        {
          channelType: recipient.channelType,
          accountId: connection.accountId,
          accessToken: connection.accessToken,
          recipientId: recipient.externalUserId,
          audioBuffer: voice.audioBuffer,
          mimeType: voice.mimeType,
        },
        AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
      );
      await withTenantContext(tenantId, (tx) =>
        tx.message.update({
          where: { id: turn.messageId },
          // Attached only now: a draft never owns a file, and staff only see audio
          // the customer really got.
          data: {
            isVoiceReply: true,
            mediaStorageKey: voice.storageKey,
            mediaMimeType: voice.mimeType,
            mediaMetadata: { debounceTurn: generation, audioExternalMessageId: externalMessageId },
          },
        }),
      );
      return true;
    } catch (err: unknown) {
      logger.warn(
        {
          tenantId,
          conversationId,
          correlationId,
          err: err instanceof MetaProviderError ? err.toLog() : err,
        },
        'voice reply send failed',
      );
      return false;
    }
  }

  /** The Graph call failed: decides between retry, permanent failure and "unknown". */
  async function recordSendFailure(
    ref: TurnRef,
    turn: StoredTurn,
    err: unknown,
  ): Promise<DebouncedReplyOutcome | null> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    const metaError = err instanceof MetaProviderError ? err : null;
    const notAccepted = metaError?.notAccepted === true;
    const alertOwed = turn.kind === 'escalation' && !turn.managerAlertSent;
    const result = await withTenantContext(tenantId, async (tx) => {
      const state = await lockTurnState(tx, conversationId);
      // Anything not provably rejected may have been delivered: never resent.
      const to = !notAccepted ? 'AMBIGUOUS' : metaError.retryable ? 'READY' : 'FAILED';
      const target = { generation, messageId: turn.messageId };
      if (!(await transitionTurn(tx, conversationId, target, ['SEND_ATTEMPTED'], to))) {
        const current = await findTurn(tx, conversationId, generation);
        await settleGeneration(tx, conversationId, generation, { keepPending: alertOwed });
        return current?.status === 'SENT' ? 'HEALED' : 'SETTLED';
      }
      if (to === 'READY') {
        // Only a human fence clears our token; `answered` may also have been raised
        // by a newer message that arrived during an escalation.
        if (state === null || state.leaseToken === ref.leaseToken) return to;
        // A human took over during the call and settled this turn: drop the draft.
        await cancelReadyTurns(tx, conversationId, { generation });
        return 'CANCELLED';
      }
      await settleGeneration(tx, conversationId, generation, { keepPending: alertOwed });
      return to;
    });
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
    // Meta's echo already proved the delivery.
    if (result === 'HEALED') return null;
    if (result === 'SETTLED') return { status: 'already_settled' };
    logger.warn(
      {
        tenantId,
        conversationId,
        correlationId,
        turnStatus: result,
        err: metaError?.toLog() ?? { name: err instanceof Error ? err.name : 'unknown' },
      },
      'ai reply send failed',
    );
    if (result === 'AMBIGUOUS') {
      reportAmbiguous(ref, generation);
      return { status: 'ambiguous_send' };
    }
    if (result === 'CANCELLED') return { status: 'skipped_human' };
    if (result === 'FAILED') {
      throw new UnrecoverableError(`Meta send failed (${metaError?.kind ?? 'unknown'})`);
    }
    throw err;
  }

  /** Manager alert (escalation) → fence → Graph send → record. */
  async function deliver(
    ref: TurnRef,
    stored: StoredTurn,
    connection: ActiveMetaConnection,
    recipient: Recipient,
    voice: VoiceReply | null,
  ): Promise<{ outcome: DebouncedReplyOutcome | null; voiceSent: boolean; alertOwed: boolean }> {
    const { tenantId, conversationId, generation } = ref;
    let turn = stored;
    if (turn.kind === 'escalation' && !turn.managerAlertSent) {
      // Staff must know even if the customer reply never gets through.
      turn = { ...turn, managerAlertSent: await alertManagers(ref, recipient) };
    }
    const alertOwed = turn.kind === 'escalation' && !turn.managerAlertSent;

    const blocked = await passFence(ref, turn.kind);
    if (blocked !== null) return { outcome: blocked, voiceSent: false, alertOwed: false };

    let externalMessageId: string;
    try {
      ({ externalMessageId } = await deps.metaProvider.sendTextMessage(
        {
          channelType: recipient.channelType,
          accountId: connection.accountId,
          accessToken: connection.accessToken,
          recipientId: recipient.externalUserId,
          text: turn.text,
        },
        AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
      ));
    } catch (err: unknown) {
      const outcome = await recordSendFailure(ref, turn, err);
      return { outcome, voiceSent: false, alertOwed };
    }
    // If this TX fails, the turn stays SEND_ATTEMPTED and the retry will not resend.
    await withTenantContext(tenantId, async (tx) => {
      await lockTurnState(tx, conversationId);
      await markSent(
        tx,
        conversationId,
        { generation, messageId: turn.messageId },
        externalMessageId,
      );
      await tx.$executeRaw`
        UPDATE conversations c
           SET last_message_at = GREATEST(c.last_message_at, m.created_at), updated_at = now()
          FROM messages m
         WHERE c.id = ${conversationId}::uuid AND m.id = ${turn.messageId}::uuid`;
      await settleGeneration(tx, conversationId, generation, { keepPending: alertOwed });
    });
    const voiceSent =
      voice !== null && (await sendVoiceNote(ref, turn, connection, recipient, voice));
    return { outcome: null, voiceSent, alertOwed };
  }

  /** The retry (or the sweeper) sends only the alert: the customer reply is settled. */
  function throwIfAlertOwed(alertOwed: boolean): void {
    if (alertOwed) throw new Error('Handoff manager alert was not delivered');
  }

  async function discardVoice(voice: VoiceReply | null, correlationId: string): Promise<void> {
    if (voice === null) return;
    try {
      await deps.storage.deleteObject(voice.storageKey);
    } catch (err: unknown) {
      logger.warn({ err, correlationId }, 'failed to delete unused voice reply');
    }
  }

  async function runFresh(
    ref: TurnRef,
    claimed: Extract<Claim, { kind: 'fresh' }>,
    finalAttempt: boolean,
  ): Promise<DebouncedReplyOutcome> {
    const { tenantId, conversationId, generation, correlationId } = ref;
    const { ctx, batch, allowance, recipient, connection } = claimed;
    if (claimed.alertLevel !== null) {
      await sendQuotaAlert(tenantId, claimed.alertLevel, allowance, correlationId);
    }
    const last = batch.at(-1);
    if (last === undefined) return { status: 'empty' };

    // No TX from here to `persist`: media understanding, LLM with tools, optional TTS.
    const understood = await understandBatch(ref, ctx, batch, claimed.mediaToOpen);
    const handoff = createHandoffToolset();
    const channel: ChannelBookingMode = {
      mode: 'live',
      calendarConnected: (await deps.calendarService.getActiveConnection(tenantId)) !== null,
    };
    const tools = guardWritingTools(
      combineToolsets(
        engine.bookingToolset({
          tenantId,
          ctx,
          conversationId,
          messageId: last.id,
          correlationId,
          channel,
        }),
        handoff,
      ),
      () => checkpoint(ref, tools.changedBooking()),
    );
    await checkpoint(ref, false);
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
        if (finalAttempt) await persistFailureNote(ref);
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
    const handoffRequest = handoff.requested();
    const kind: AiTurnKind =
      handoffRequest !== null ? 'escalation' : tools.changedBooking() ? 'booking' : 'reply';

    // Short TX: usage is always kept; the reply only if this turn may still speak.
    const persisted = await withTenantContext(
      tenantId,
      async (tx): Promise<StoredTurn | AbortReason> => {
        const state = await lockTurnState(tx, conversationId);
        await persistUsage(tx, {
          tenantId,
          conversationId,
          result,
          mediaUsage: voice === null ? [] : [voice.usage],
          correlationId,
        });
        if (state?.mode !== 'AI') return 'skipped_human';
        if (!state.leaseActive || state.leaseToken !== ref.leaseToken) return 'lease_lost';
        if (kind === 'reply' && state.generation > generation) return 'superseded';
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
          },
          select: { id: true, body: true },
        });
        await tx.aiReplyTurn.create({
          data: { conversationId, generation, tenantId, messageId: message.id, kind },
        });
        if (kind === 'escalation') {
          await tx.conversation.update({
            where: { id: conversationId },
            data: onPermanentHandover(AI_ESCALATION_REASON, now()),
          });
          await holdPendingFor(tx, conversationId, generation);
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
        return { kind, messageId: message.id, text: message.body, managerAlertSent: false };
      },
    );
    if (typeof persisted === 'string') {
      // A human took over or the customer wrote again while the AI was thinking.
      await discardVoice(voice, correlationId);
      return { status: persisted };
    }
    if (kind === 'escalation') {
      await cancelAiResumeSafely(deps.aiResume, logger, {
        tenantId,
        conversationId,
        correlationId,
      });
      await deps.publisher.publish(tenantId, 'conversation.updated', conversationId);
    }

    let voiceSent = false;
    let outcome: DebouncedReplyOutcome | null;
    let alertOwed: boolean;
    try {
      ({ outcome, voiceSent, alertOwed } = await deliver(
        ref,
        persisted,
        connection,
        recipient,
        voice,
      ));
    } finally {
      // A resumed turn is sent as text only, so an unsent file has no further use.
      if (!voiceSent) await discardVoice(voice, correlationId);
    }
    await deps.publisher.publish(tenantId, 'message.created', conversationId);
    throwIfAlertOwed(alertOwed);
    if (outcome !== null) return outcome;

    if (kind !== 'escalation') {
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
    }
    return {
      status: 'sent',
      handoff: kind === 'escalation',
      voice: voiceSent,
      batched: batch.length,
      resumed: false,
    };
  }

  /** Retry of a stored reply: no second LLM call, no booking tools. */
  async function runResume(
    ref: TurnRef,
    claimed: Extract<Claim, { kind: 'resume' | 'flush' }>,
  ): Promise<DebouncedReplyOutcome> {
    const { turn, connection, recipient } = claimed;
    const { outcome, alertOwed } = await deliver(ref, turn, connection, recipient, null);
    await deps.publisher.publish(ref.tenantId, 'message.created', ref.conversationId);
    throwIfAlertOwed(alertOwed);
    return (
      outcome ?? {
        status: 'sent',
        handoff: turn.kind === 'escalation',
        voice: false,
        batched: 0,
        resumed: true,
      }
    );
  }

  /**
   * Sends the older booking confirmation. `null`: it is terminal (sent, failed or
   * ambiguous) and settled, so the newer turn may be claimed. A retryable
   * rejection throws: the newer turn is never answered out of order.
   */
  async function flushOlder(
    ref: TurnRef,
    claimed: Extract<Claim, { kind: 'flush' }>,
  ): Promise<DebouncedReplyOutcome | null> {
    const older: TurnRef = { ...ref, generation: claimed.generation };
    try {
      const outcome = await runResume(older, claimed);
      const terminal: readonly DebouncedReplyOutcome['status'][] = [
        'sent',
        'ambiguous_send',
        'already_settled',
      ];
      return terminal.includes(outcome.status) ? null : outcome;
    } catch (err: unknown) {
      // Permanently rejected: staff see the failed message, the customer still
      // gets an answer to the newer one.
      if (err instanceof UnrecoverableError) return null;
      throw err;
    } finally {
      await release(ref);
    }
  }

  async function runAlertOnly(
    ref: TurnRef,
    claimed: Extract<Claim, { kind: 'alert_only' }>,
  ): Promise<DebouncedReplyOutcome> {
    throwIfAlertOwed(!(await alertManagers(ref, claimed.recipient)));
    await withTenantContext(ref.tenantId, async (tx) => {
      await lockTurnState(tx, ref.conversationId);
      await settleGeneration(tx, ref.conversationId, ref.generation);
    });
    return { status: 'alert_sent' };
  }

  async function release(ref: TurnRef): Promise<void> {
    try {
      await withTenantContext(ref.tenantId, (tx) =>
        releaseLease(tx, ref.conversationId, ref.leaseToken),
      );
    } catch (err: unknown) {
      logger.warn(
        { err, tenantId: ref.tenantId, conversationId: ref.conversationId },
        'ai turn lease release failed; it will expire on its own',
      );
    }
  }

  return {
    async process(
      payload: DebounceJobPayload,
      options: { finalAttempt: boolean } = { finalAttempt: true },
    ): Promise<DebouncedReplyOutcome> {
      const ref: TurnRef = { ...payload, leaseToken: randomUUID() };
      const { tenantId, conversationId, correlationId } = ref;
      let claimed = await claim(ref);
      for (let flushes = 0; claimed.kind === 'flush'; flushes += 1) {
        if (flushes === MAX_FLUSHES_PER_RUN) {
          await release(ref);
          logger.warn(
            { tenantId, conversationId, correlationId, flushes },
            'too many unsent booking replies for one run; continuing later',
          );
          return { status: 'busy' };
        }
        const stop = await flushOlder(ref, claimed);
        if (stop !== null) return stop;
        // Claims again from scratch: new lease, messages and history now that the
        // older turn is settled.
        claimed = await claim(ref);
      }
      if (claimed.kind === 'done') {
        const { status } = claimed.outcome;
        if (status === 'budget_exhausted' || status === 'no_channel') {
          logger.warn(
            { tenantId, conversationId, correlationId, reason: status },
            'ai reply skipped',
          );
        }
        return claimed.outcome;
      }
      if (claimed.kind === 'paused') {
        const { allowance, alertLevel } = claimed;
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
      // The lease is ours from here on.
      try {
        switch (claimed.kind) {
          case 'fresh':
            return await runFresh(ref, claimed, options.finalAttempt);
          case 'resume':
            return await runResume(ref, claimed);
          case 'alert_only':
            return await runAlertOnly(ref, claimed);
        }
      } catch (err: unknown) {
        if (!(err instanceof TurnAbortedError)) throw err;
        return { status: err.reason };
      } finally {
        if (claimed.kind === 'fresh') claimed.releaseMedia();
        await release(ref);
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
  busyRetryDelayMs?: number;
}): DebouncedReplyWorker {
  const busyDelayMs = deps.busyRetryDelayMs ?? BUSY_RETRY_DELAY_MS;
  const handler = async (
    job: Job<unknown, DebouncedReplyOutcome>,
    token?: string,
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
    const fields = {
      jobId: job.id,
      conversationId: parsed.data.conversationId,
      generation: parsed.data.generation,
      correlationId: parsed.data.correlationId,
      outcome,
    };
    if (outcome.status === 'busy') {
      // Starts that did not end in a counted attempt were all delays like this one.
      const delays = job.attemptsStarted - job.attemptsMade - 1;
      if (delays < BUSY_MAX_DELAYS) {
        await job.moveToDelayed(Date.now() + stepAsideDelayMs(busyDelayMs), token);
        throw new DelayedError();
      }
      deps.logger.warn(fields, 'ai reply job gave up waiting; the sweeper will resume the turn');
      return outcome;
    }
    deps.logger.info(fields, 'ai reply job processed');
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
