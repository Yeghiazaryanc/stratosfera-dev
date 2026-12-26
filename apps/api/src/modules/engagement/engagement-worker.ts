import { Prisma, withTenantContext } from '@stratosfera/db';
import {
  ENGAGEMENT_QUEUE,
  type EngagementJobPayload,
  EngagementJobPayloadSchema,
  FOLLOW_UP_MAX_WINDOW_MS,
  type FollowUpJobPayload,
  type LanguageCode,
  type ReviewJobPayload,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { messageLocale } from '../ai/language';
import { AMBIGUOUS_SEND_ALERT } from '../meta/meta-provider';
import { writeAudit } from '../shared/audit';
import type {
  EngagementDispatcher,
  EngagementKind,
  EngagementMessage,
} from './engagement-dispatcher';
import { followUpText, reviewText } from './engagement-messages';

type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// Pure decisions (unit-tested without DB / Redis)
// ---------------------------------------------------------------------------

export type FollowUpSkipReason =
  'not_found' | 'disabled' | 'human_mode' | 'booked' | 'replied' | 'window_closed' | 'already_sent';

export interface FollowUpState {
  found: boolean;
  /** A human handles the conversation (its cancelled job may still have fired). */
  humanMode: boolean;
  enabled: boolean;
  /** A booking for this conversation / contact was created after the inquiry. */
  bookedSinceTrigger: boolean;
  /** The customer wrote again after the inquiry. */
  repliedSinceTrigger: boolean;
  lastCustomerMessageAt: Date | null;
  /** A follow-up for this inquiry is already claimed or sent. */
  alreadyClaimed: boolean;
}

export type FollowUpDecision = { send: true } | { send: false; reason: FollowUpSkipReason };

export function decideFollowUp(state: FollowUpState, nowMs: number): FollowUpDecision {
  if (!state.found) return { send: false, reason: 'not_found' };
  if (!state.enabled) return { send: false, reason: 'disabled' };
  if (state.alreadyClaimed) return { send: false, reason: 'already_sent' };
  if (state.humanMode) return { send: false, reason: 'human_mode' };
  if (state.bookedSinceTrigger) return { send: false, reason: 'booked' };
  if (state.repliedSinceTrigger) return { send: false, reason: 'replied' };
  if (
    state.lastCustomerMessageAt === null ||
    nowMs - state.lastCustomerMessageAt.getTime() >= FOLLOW_UP_MAX_WINDOW_MS
  ) {
    return { send: false, reason: 'window_closed' };
  }
  return { send: true };
}

export type ReviewSkipReason =
  'not_found' | 'disabled' | 'not_confirmed' | 'rescheduled' | 'no_review_link' | 'already_sent';

export interface ReviewState {
  found: boolean;
  enabled: boolean;
  status: string | null;
  endAt: Date | null;
  reviewUrl: string | null;
  googleMapsUrl: string | null;
  alreadyClaimed: boolean;
}

export type ReviewDecision =
  { send: true; reviewLink: string } | { send: false; reason: ReviewSkipReason };

export function decideReview(state: ReviewState, payloadEndAtIso: string): ReviewDecision {
  if (!state.found || state.endAt === null) return { send: false, reason: 'not_found' };
  if (!state.enabled) return { send: false, reason: 'disabled' };
  if (state.status !== 'CONFIRMED') return { send: false, reason: 'not_confirmed' };
  if (state.endAt.getTime() !== Date.parse(payloadEndAtIso)) {
    return { send: false, reason: 'rescheduled' };
  }
  if (state.alreadyClaimed) return { send: false, reason: 'already_sent' };
  const reviewLink = state.reviewUrl ?? state.googleMapsUrl;
  if (reviewLink === null) return { send: false, reason: 'no_review_link' };
  return { send: true, reviewLink };
}

// ---------------------------------------------------------------------------
// Claim bookkeeping (audit rows double as the idempotency ledger)
// ---------------------------------------------------------------------------

const AUDIT_ACTIONS: Readonly<
  Record<EngagementKind, { claimed: string; sent: string; unconfirmed: string; failed: string }>
> = {
  follow_up: {
    claimed: 'engagement.followup.claimed',
    sent: 'engagement.followup.sent',
    unconfirmed: 'engagement.followup.unconfirmed',
    failed: 'engagement.followup.failed',
  },
  review: {
    claimed: 'engagement.review_booster.claimed',
    sent: 'engagement.review_booster.sent',
    unconfirmed: 'engagement.review_booster.unconfirmed',
    failed: 'engagement.review_booster.failed',
  },
};

/**
 * Claimed and not later released by a `failed` row → taken. A dispatch that
 * throws sent nothing and releases the claim so the BullMQ retry can try again;
 * otherwise (also with an unknown outcome) at most one message per claim key is
 * ever sent.
 */
async function isClaimed(tx: Tx, kind: EngagementKind, claimKey: string): Promise<boolean> {
  const actions = AUDIT_ACTIONS[kind];
  const where = (action: string) => ({
    action,
    metadata: { path: ['claimKey'], equals: claimKey },
  });
  // Sequential: one interactive TX = one connection.
  const claimed = await tx.auditLog.count({ where: where(actions.claimed) });
  if (claimed === 0) return false;
  const failed = await tx.auditLog.count({ where: where(actions.failed) });
  return claimed > failed;
}

function languageOf(text: string | undefined, fallback: string): LanguageCode {
  return messageLocale(text, fallback);
}

// ---------------------------------------------------------------------------
// Processors: TX1 (check + claim) → dispatch OUTSIDE any TX → TX2 (outcome)
// ---------------------------------------------------------------------------

export type EngagementOutcome =
  | { status: 'sent'; delivery: string }
  /** The customer may or may not have it; never sent again. */
  | { status: 'unconfirmed' }
  | { status: 'skipped'; reason: FollowUpSkipReason | ReviewSkipReason };

interface ClaimedDispatch {
  message: EngagementMessage;
  claimKey: string;
  resourceType: 'conversation' | 'booking';
  resourceId: string;
}

export interface EngagementProcessorDeps {
  dispatcher: EngagementDispatcher;
  /** Called once per unknown outcome, before it is saved: a failed save must not hide it. */
  onUnconfirmed?: () => void;
  now?: () => Date;
}

async function lock(tx: Tx, tenantId: string, scope: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId} || ${scope}))`);
}

/** TX1 for a follow-up: re-check eligibility and claim it atomically. */
async function claimFollowUp(
  payload: FollowUpJobPayload,
  nowMs: number,
): Promise<ClaimedDispatch | { skipped: FollowUpSkipReason }> {
  return withTenantContext(payload.tenantId, async (tx) => {
    await lock(tx, payload.tenantId, `:followup:${payload.conversationId}`);
    const triggerAt = new Date(payload.triggerAt);
    const conversation = await tx.conversation.findFirst({
      where: { id: payload.conversationId },
      select: {
        contactId: true,
        mode: true,
        isSandbox: true,
        contact: { select: { channelType: true, email: true } },
        tenant: { select: { name: true, defaultLanguage: true } },
      },
    });
    const config = await tx.aiConfig.findFirst({ select: { smartFollowUpEnabled: true } });
    const booking = await tx.booking.findFirst({
      where: {
        OR: [
          { conversationId: payload.conversationId },
          ...(conversation === null ? [] : [{ contactId: conversation.contactId }]),
        ],
        createdAt: { gt: triggerAt },
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
      select: { id: true },
    });
    const laterCustomer = await tx.message.findFirst({
      where: {
        conversationId: payload.conversationId,
        senderType: 'CUSTOMER',
        createdAt: { gt: triggerAt },
        id: { not: payload.triggerMessageId },
      },
      select: { id: true },
    });
    const lastCustomer = await tx.message.findFirst({
      where: { conversationId: payload.conversationId, senderType: 'CUSTOMER' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true },
    });
    const trigger = await tx.message.findFirst({
      where: { id: payload.triggerMessageId },
      select: { body: true, mediaTranscript: true },
    });
    const alreadyClaimed = await isClaimed(tx, 'follow_up', payload.triggerMessageId);

    const decision = decideFollowUp(
      {
        found: conversation !== null,
        humanMode: conversation?.mode === 'HUMAN',
        enabled: config?.smartFollowUpEnabled ?? true,
        bookedSinceTrigger: booking !== null,
        repliedSinceTrigger: laterCustomer !== null,
        lastCustomerMessageAt: lastCustomer?.createdAt ?? null,
        alreadyClaimed,
      },
      nowMs,
    );
    if (!decision.send || conversation === null) {
      return { skipped: decision.send ? 'not_found' : decision.reason };
    }

    const locale = languageOf(
      trigger?.mediaTranscript ?? trigger?.body,
      conversation.tenant.defaultLanguage,
    );
    await writeAudit(tx, {
      tenantId: payload.tenantId,
      actorUserId: null,
      action: AUDIT_ACTIONS.follow_up.claimed,
      resourceType: 'conversation',
      resourceId: payload.conversationId,
      metadata: { claimKey: payload.triggerMessageId },
      correlationId: payload.correlationId,
    });
    return {
      claimKey: payload.triggerMessageId,
      resourceType: 'conversation',
      resourceId: payload.conversationId,
      message: {
        kind: 'follow_up',
        tenantId: payload.tenantId,
        conversationId: payload.conversationId,
        bookingId: null,
        contactId: conversation.contactId,
        channelType: conversation.contact.channelType,
        email: conversation.contact.email,
        businessName: conversation.tenant.name,
        isSandbox: conversation.isSandbox,
        locale,
        text: followUpText(locale, conversation.tenant.name),
        emailKey: `followup-${payload.triggerMessageId}`,
        reviewLink: null,
        correlationId: payload.correlationId,
      },
    };
  });
}

/** TX1 for a review check: booking still CONFIRMED at the same `endAt`, then claim. */
async function claimReview(
  payload: ReviewJobPayload,
): Promise<ClaimedDispatch | { skipped: ReviewSkipReason }> {
  const claimKey = `${payload.bookingId}@${payload.endAt}`;
  return withTenantContext(payload.tenantId, async (tx) => {
    await lock(tx, payload.tenantId, `:review:${payload.bookingId}`);
    const booking = await tx.booking.findFirst({
      where: { id: payload.bookingId },
      select: {
        status: true,
        endAt: true,
        contactId: true,
        conversationId: true,
        contact: { select: { channelType: true, email: true } },
        conversation: { select: { isSandbox: true } },
        tenant: { select: { name: true, defaultLanguage: true } },
      },
    });
    const config = await tx.aiConfig.findFirst({
      select: { reviewBoosterEnabled: true, reviewUrl: true, googleMapsUrl: true },
    });
    const alreadyClaimed = await isClaimed(tx, 'review', claimKey);
    const decision = decideReview(
      {
        found: booking !== null,
        enabled: config?.reviewBoosterEnabled ?? true,
        status: booking?.status ?? null,
        endAt: booking?.endAt ?? null,
        reviewUrl: config?.reviewUrl ?? null,
        googleMapsUrl: config?.googleMapsUrl ?? null,
        alreadyClaimed,
      },
      payload.endAt,
    );
    if (!decision.send || booking === null) {
      return { skipped: decision.send ? 'not_found' : decision.reason };
    }

    const lastCustomer =
      booking.conversationId === null
        ? null
        : await tx.message.findFirst({
            where: { conversationId: booking.conversationId, senderType: 'CUSTOMER' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { body: true, mediaTranscript: true },
          });
    const locale = languageOf(
      lastCustomer?.mediaTranscript ?? lastCustomer?.body,
      booking.tenant.defaultLanguage,
    );
    await writeAudit(tx, {
      tenantId: payload.tenantId,
      actorUserId: null,
      action: AUDIT_ACTIONS.review.claimed,
      resourceType: 'booking',
      resourceId: payload.bookingId,
      metadata: { claimKey },
      correlationId: payload.correlationId,
    });
    return {
      claimKey,
      resourceType: 'booking',
      resourceId: payload.bookingId,
      message: {
        kind: 'review',
        tenantId: payload.tenantId,
        conversationId: booking.conversationId,
        bookingId: payload.bookingId,
        contactId: booking.contactId,
        channelType: booking.contact.channelType,
        email: booking.contact.email,
        businessName: booking.tenant.name,
        isSandbox: booking.conversation?.isSandbox ?? false,
        locale,
        text: reviewText(locale, booking.tenant.name, decision.reviewLink),
        emailKey: `review-${payload.bookingId}-${String(booking.endAt.getTime())}`,
        reviewLink: decision.reviewLink,
        correlationId: payload.correlationId,
      },
    };
  });
}

/** Dispatch strictly outside any TX, then persist the outcome in TX2. */
async function dispatchClaimed(
  claimed: ClaimedDispatch,
  deps: EngagementProcessorDeps,
): Promise<EngagementOutcome> {
  const { message } = claimed;
  const actions = AUDIT_ACTIONS[message.kind];
  let delivery: string;
  try {
    ({ delivery } = await deps.dispatcher.dispatch(message));
  } catch (err: unknown) {
    // Nothing was sent: release the claim so the BullMQ retry may try again.
    await withTenantContext(message.tenantId, (tx) =>
      writeAudit(tx, {
        tenantId: message.tenantId,
        actorUserId: null,
        action: actions.failed,
        resourceType: claimed.resourceType,
        resourceId: claimed.resourceId,
        metadata: { claimKey: claimed.claimKey },
        correlationId: message.correlationId,
      }),
    );
    throw err;
  }

  const unconfirmed = delivery === 'unconfirmed';
  if (unconfirmed) deps.onUnconfirmed?.();
  // If this fails, the claim stays: the BullMQ retry skips and never sends again.
  await withTenantContext(message.tenantId, async (tx) => {
    await writeAudit(tx, {
      tenantId: message.tenantId,
      actorUserId: null,
      action: unconfirmed ? actions.unconfirmed : actions.sent,
      resourceType: claimed.resourceType,
      resourceId: claimed.resourceId,
      metadata: {
        claimKey: claimed.claimKey,
        channel: message.channelType,
        delivery,
        locale: message.locale,
      },
      correlationId: message.correlationId,
    });
    if (message.isSandbox && message.conversationId !== null) {
      const created = await tx.message.create({
        data: {
          tenantId: message.tenantId,
          conversationId: message.conversationId,
          senderType: 'AI',
          body: message.text,
          correlationId: message.correlationId,
          deliveryStatus: 'SENT',
        },
      });
      await tx.conversation.update({
        where: { id: message.conversationId },
        data: { lastMessageAt: created.createdAt },
      });
    }
  });
  return unconfirmed ? { status: 'unconfirmed' } : { status: 'sent', delivery };
}

export async function processFollowUpJob(
  payload: FollowUpJobPayload,
  deps: EngagementProcessorDeps,
): Promise<EngagementOutcome> {
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const claimed = await claimFollowUp(payload, nowMs);
  if ('skipped' in claimed) return { status: 'skipped', reason: claimed.skipped };
  return dispatchClaimed(claimed, deps);
}

export async function processReviewJob(
  payload: ReviewJobPayload,
  deps: EngagementProcessorDeps,
): Promise<EngagementOutcome> {
  const claimed = await claimReview(payload);
  if ('skipped' in claimed) return { status: 'skipped', reason: claimed.skipped };
  return dispatchClaimed(claimed, deps);
}

export function processEngagementJob(
  payload: EngagementJobPayload,
  deps: EngagementProcessorDeps,
): Promise<EngagementOutcome> {
  return payload.kind === 'follow_up'
    ? processFollowUpJob(payload, deps)
    : processReviewJob(payload, deps);
}

// ---------------------------------------------------------------------------
// BullMQ worker
// ---------------------------------------------------------------------------

export interface EngagementWorker {
  worker: Worker<EngagementJobPayload, EngagementOutcome>;
  close(): Promise<void>;
}

export function createEngagementWorker(deps: {
  connection: Redis;
  prefix: string;
  dispatcher: EngagementDispatcher;
  logger: Logger;
  concurrency?: number;
}): EngagementWorker {
  const processor = async (job: Job<unknown, EngagementOutcome>): Promise<EngagementOutcome> => {
    const parsed = EngagementJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: ENGAGEMENT_QUEUE }, 'invalid engagement job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const { data } = parsed;
    const outcome = await processEngagementJob(data, {
      dispatcher: deps.dispatcher,
      onUnconfirmed() {
        deps.logger.error(
          {
            alert: AMBIGUOUS_SEND_ALERT,
            tenantId: data.tenantId,
            kind: data.kind,
            ...(data.kind === 'follow_up'
              ? { conversationId: data.conversationId }
              : { bookingId: data.bookingId }),
            correlationId: data.correlationId,
          },
          'engagement message outcome unknown; not resending',
        );
      },
    });
    deps.logger.info(
      {
        jobId: job.id,
        kind: parsed.data.kind,
        correlationId: parsed.data.correlationId,
        outcome,
      },
      'engagement job processed',
    );
    return outcome;
  };
  const worker = new Worker<EngagementJobPayload, EngagementOutcome>(ENGAGEMENT_QUEUE, processor, {
    connection: deps.connection,
    prefix: deps.prefix,
    concurrency: deps.concurrency ?? 5,
  });
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'engagement worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
