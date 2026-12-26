import type { Prisma } from '@stratosfera/db';
import {
  type AiTurnKind,
  AiTurnKindSchema,
  type AiTurnStatus,
  AiTurnStatusSchema,
  type ConversationMode,
  type MetaChannelType,
} from '@stratosfera/shared';
import { z } from 'zod';
import { healOutboundEcho } from './outbound-message';

/**
 * Durable state of omnichannel AI turns (migration 0012). Postgres owns the
 * generation, the pending turn, the lease and the send intent; Redis / BullMQ
 * only transport `(tenantId, conversationId, generation)`.
 *
 * Every function runs inside the caller's short tenant TX and uses the database
 * clock. None of these transactions may span an LLM, email or Graph call.
 */
type Tx = Prisma.TransactionClient;

/** Longer than any single step between two renewals (LLM / media 20 s, Graph 15 s). */
export const AI_LEASE_TTL_SEC = 120;
/** The sweeper leaves a new turn alone for the debounce window plus this long. */
export const AI_PENDING_GRACE_SEC = 60;
/** While a worker owns the turn, the sweeper waits past the lease and BullMQ's own retries. */
const AI_PENDING_CLAIMED_SEC = AI_LEASE_TTL_SEC + 60;
/** Upper bound of customer messages answered by one turn. */
export const AI_TURN_MAX_MESSAGES = 50;
/** Only a recent send of ours may be recognised by its text (see `healOwnEcho`). */
const ECHO_HEAL_WINDOW_MINUTES = 5;

const TurnStateSchema = z.object({
  mode: z.enum(['AI', 'HUMAN']),
  generation: z.number().int(),
  answered: z.number().int(),
  pending: z.number().int().nullable(),
  leaseToken: z.uuid().nullable(),
  leaseActive: z.boolean(),
});
export type TurnState = z.infer<typeof TurnStateSchema>;

export interface AiTurn {
  generation: number;
  kind: AiTurnKind;
  status: AiTurnStatus;
  messageId: string | null;
  managerAlertSentAt: Date | null;
  createdAt: Date;
}

const turnSelect = {
  generation: true,
  kind: true,
  status: true,
  messageId: true,
  managerAlertSentAt: true,
  createdAt: true,
} as const;

function toTurn(row: {
  generation: number;
  kind: string;
  status: string;
  messageId: string | null;
  managerAlertSentAt: Date | null;
  createdAt: Date;
}): AiTurn {
  return {
    ...row,
    kind: AiTurnKindSchema.parse(row.kind),
    status: AiTurnStatusSchema.parse(row.status),
  };
}

/** Row-locks the conversation and reads its turn state (`null`: not visible to this tenant). */
export async function lockTurnState(tx: Tx, conversationId: string): Promise<TurnState | null> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT mode::text AS "mode",
           ai_generation AS "generation",
           ai_answered_generation AS "answered",
           ai_pending_generation AS "pending",
           ai_lease_token::text AS "leaseToken",
           COALESCE(ai_lease_token IS NOT NULL AND ai_lease_expires_at > now(), false) AS "leaseActive"
      FROM conversations
     WHERE id = ${conversationId}::uuid
       FOR UPDATE`;
  return rows.length === 0 ? null : TurnStateSchema.parse(rows[0]);
}

/**
 * A new customer message for the AI: next generation + pending turn, in the TX
 * that stores the message. Returns the generation to stamp on that message.
 */
export async function beginPendingTurn(
  tx: Tx,
  conversationId: string,
  debounceSeconds: number,
): Promise<number> {
  const rows = await tx.$queryRaw<unknown[]>`
    UPDATE conversations
       SET ai_generation = ai_generation + 1,
           ai_pending_generation = ai_generation + 1,
           ai_pending_due_at =
             now() + make_interval(secs => ${debounceSeconds + AI_PENDING_GRACE_SEC}::int),
           ai_pending_sweeps = 0,
           updated_at = now()
     WHERE id = ${conversationId}::uuid
    RETURNING ai_generation AS "generation"`;
  return z.object({ generation: z.number().int().positive() }).parse(rows[0]).generation;
}

/** Takes the lease (the caller holds the row lock and saw no active lease). */
export async function acquireLease(tx: Tx, conversationId: string, token: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_lease_token = ${token}::uuid,
           ai_lease_expires_at = now() + make_interval(secs => ${AI_LEASE_TTL_SEC}::int),
           ai_pending_due_at = GREATEST(
             ai_pending_due_at, now() + make_interval(secs => ${AI_PENDING_CLAIMED_SEC}::int))
     WHERE id = ${conversationId}::uuid`;
}

/** Extends our lease. `null`: it expired, was taken over, or a human fenced it. */
export async function renewLease(
  tx: Tx,
  conversationId: string,
  token: string,
): Promise<{ mode: ConversationMode; generation: number } | null> {
  const rows = await tx.$queryRaw<unknown[]>`
    UPDATE conversations
       SET ai_lease_expires_at = now() + make_interval(secs => ${AI_LEASE_TTL_SEC}::int)
     WHERE id = ${conversationId}::uuid
       AND ai_lease_token = ${token}::uuid
       AND ai_lease_expires_at > now()
    RETURNING mode::text AS "mode", ai_generation AS "generation"`;
  return rows.length === 0
    ? null
    : TurnStateSchema.pick({ mode: true, generation: true }).parse(rows[0]);
}

/** Drops the lease, only if it is still ours. */
export async function releaseLease(tx: Tx, conversationId: string, token: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_lease_token = NULL, ai_lease_expires_at = NULL
     WHERE id = ${conversationId}::uuid
       AND ai_lease_token = ${token}::uuid`;
}

/**
 * Settles `generation`: the answered mark only moves forward, and the pending
 * turn is cleared only if it is still this one (a newer message keeps its own).
 * `keepPending` leaves it to the sweeper (escalation whose manager alert is owed).
 */
export async function settleGeneration(
  tx: Tx,
  conversationId: string,
  generation: number,
  options: { keepPending?: boolean } = {},
): Promise<void> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_answered_generation = GREATEST(ai_answered_generation, ${generation}::int)
     WHERE id = ${conversationId}::uuid`;
  if (options.keepPending === true) return;
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_pending_generation = NULL, ai_pending_due_at = NULL, ai_pending_sweeps = 0
     WHERE id = ${conversationId}::uuid
       AND ai_pending_generation = ${generation}::int`;
}

/** An escalation owns the conversation's pending turn, even if a newer message arrived meanwhile. */
export async function holdPendingFor(
  tx: Tx,
  conversationId: string,
  generation: number,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_pending_generation = ${generation}::int,
           ai_pending_due_at = now() + make_interval(secs => ${AI_PENDING_CLAIMED_SEC}::int)
     WHERE id = ${conversationId}::uuid`;
}

/**
 * The turn waits for a free media slot and holds no lease. Without this the
 * sweeper would count every wait as a stuck turn and give up on it.
 */
export async function deferPendingTurn(tx: Tx, conversationId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_pending_due_at = GREATEST(
             ai_pending_due_at, now() + make_interval(secs => ${AI_PENDING_GRACE_SEC}::int))
     WHERE id = ${conversationId}::uuid
       AND ai_pending_generation IS NOT NULL`;
}

/** Marks files no AI turn will open; the other metadata keys stay. */
export async function markMediaSkipped(
  tx: Tx,
  conversationId: string,
  messageIds: readonly string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  await tx.$executeRaw`
    UPDATE messages
       SET media_metadata =
             CASE WHEN jsonb_typeof(media_metadata) = 'object' THEN media_metadata ELSE '{}'::jsonb END
             || '{"aiSkipped": true}'::jsonb
     WHERE conversation_id = ${conversationId}::uuid
       AND id = ANY(${[...messageIds]}::uuid[])`;
}

/**
 * Cancels unsent turns and deletes their drafts, so a reply nobody received never
 * shows up in the Inbox, the LLM history or the quota. A turn whose send already
 * started is left alone: its outcome is still recorded. Returns whether a draft
 * was removed (the caller then publishes `message.created` to refresh the thread).
 */
export async function cancelReadyTurns(
  tx: Tx,
  conversationId: string,
  filter: { generation?: number; before?: number } = {},
): Promise<boolean> {
  const turns = await tx.aiReplyTurn.findMany({
    where: {
      conversationId,
      status: 'READY',
      ...(filter.generation !== undefined && { generation: filter.generation }),
      ...(filter.before !== undefined && { generation: { lt: filter.before } }),
    },
    select: { generation: true, messageId: true },
  });
  if (turns.length === 0) return false;
  await tx.aiReplyTurn.updateMany({
    where: {
      conversationId,
      status: 'READY',
      generation: { in: turns.map((t) => t.generation) },
    },
    data: { status: 'CANCELLED' },
  });
  const { count } = await tx.message.deleteMany({
    where: {
      id: { in: turns.flatMap((t) => (t.messageId === null ? [] : [t.messageId])) },
      senderType: 'AI',
      deliveryStatus: { not: 'SENT' },
    },
  });
  return count > 0;
}

/**
 * A human takes the conversation (or hands it back): every AI turn so far is
 * settled, the running worker loses its lease and unsent replies are cancelled.
 * Call it in the TX that changes the mode, under the conversation row lock.
 * Returns whether a draft was removed (see `cancelReadyTurns`).
 */
export async function fenceAiTurns(tx: Tx, conversationId: string): Promise<boolean> {
  await tx.$executeRaw`
    UPDATE conversations
       SET ai_answered_generation = GREATEST(ai_answered_generation, ai_generation),
           ai_pending_generation = NULL,
           ai_pending_due_at = NULL,
           ai_pending_sweeps = 0,
           ai_lease_token = NULL,
           ai_lease_expires_at = NULL
     WHERE id = ${conversationId}::uuid`;
  return cancelReadyTurns(tx, conversationId);
}

export async function findTurn(
  tx: Tx,
  conversationId: string,
  generation: number,
): Promise<AiTurn | null> {
  const row = await tx.aiReplyTurn.findUnique({
    where: { conversationId_generation: { conversationId, generation } },
    select: turnSelect,
  });
  return row === null ? null : toTurn(row);
}

/** Earlier turns that never reached a terminal state. */
export async function findOpenTurnsBefore(
  tx: Tx,
  conversationId: string,
  generation: number,
): Promise<AiTurn[]> {
  const rows = await tx.aiReplyTurn.findMany({
    where: {
      conversationId,
      generation: { lt: generation },
      status: { in: ['READY', 'SEND_ATTEMPTED'] },
    },
    orderBy: { generation: 'asc' },
    select: turnSelect,
  });
  return rows.map(toTurn);
}

/**
 * Moves a turn between states; `false` if it was not in one of `from`. The
 * linked message is `FAILED` once nobody will send it again, and stays `QUEUED`
 * while a retry is due.
 */
export async function transitionTurn(
  tx: Tx,
  conversationId: string,
  turn: { generation: number; messageId: string | null },
  from: readonly AiTurnStatus[],
  to: 'READY' | 'FAILED' | 'AMBIGUOUS',
): Promise<boolean> {
  const { count } = await tx.aiReplyTurn.updateMany({
    where: { conversationId, generation: turn.generation, status: { in: [...from] } },
    data: { status: to },
  });
  if (count === 0) return false;
  if (to !== 'READY' && turn.messageId !== null) {
    await tx.message.updateMany({
      where: { id: turn.messageId, deliveryStatus: { not: 'SENT' } },
      data: { deliveryStatus: 'FAILED' },
    });
  }
  return true;
}

/** Stores the send intent. Must commit before the Graph call; `false`: no longer sendable. */
export async function markSendAttempted(
  tx: Tx,
  conversationId: string,
  generation: number,
): Promise<boolean> {
  const count = await tx.$executeRaw`
    UPDATE ai_reply_turns
       SET status = 'SEND_ATTEMPTED', send_attempted_at = now(), updated_at = now()
     WHERE conversation_id = ${conversationId}::uuid
       AND generation = ${generation}::int
       AND status = 'READY'`;
  return count === 1;
}

/** Records a confirmed send. Idempotent: our own echo may have recorded it first. */
export async function markSent(
  tx: Tx,
  conversationId: string,
  turn: { generation: number; messageId: string },
  externalMessageId: string,
): Promise<void> {
  await tx.aiReplyTurn.updateMany({
    where: {
      conversationId,
      generation: turn.generation,
      status: { in: ['SEND_ATTEMPTED', 'AMBIGUOUS'] },
    },
    data: { status: 'SENT' },
  });
  await tx.message.updateMany({
    where: { id: turn.messageId, deliveryStatus: { not: 'SENT' } },
    data: { deliveryStatus: 'SENT', externalMessageId },
  });
}

/**
 * Recognises Meta's echo of a send whose outcome was not recorded (yet), which
 * would otherwise look like the owner replying from their phone and pause the
 * AI. Exact text, same conversation, recent attempt only. AI turns first, then
 * agent replies, reminders and engagement messages. Never changes the mode.
 *
 * Instagram only: its `is_echo` also covers API sends. Meta describes WhatsApp's
 * `smb_message_echoes` as messages sent from the Business app or a linked device,
 * so there the same words are the owner's own reply and must pause the AI.
 */
export async function healOwnEcho(
  tx: Tx,
  input: {
    tenantId: string;
    channelType: MetaChannelType;
    conversationId: string;
    text: string;
    externalMessageId: string;
  },
): Promise<boolean> {
  if (input.channelType !== 'INSTAGRAM' || input.text === '') return false;
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT t.generation AS "generation", m.id::text AS "messageId",
           (t.kind = 'escalation' AND t.manager_alert_sent_at IS NULL) AS "alertOwed"
      FROM ai_reply_turns t
      JOIN messages m ON m.id = t.message_id
     WHERE t.tenant_id = ${input.tenantId}::uuid
       AND t.conversation_id = ${input.conversationId}::uuid
       AND t.status IN ('SEND_ATTEMPTED', 'AMBIGUOUS')
       AND t.send_attempted_at >= now() - make_interval(mins => ${ECHO_HEAL_WINDOW_MINUTES}::int)
       AND m.external_message_id IS NULL
       AND m.body = ${input.text}
     ORDER BY t.generation DESC
     LIMIT 1
       FOR UPDATE OF t`;
  if (rows.length === 0) {
    const since = new Date(Date.now() - ECHO_HEAL_WINDOW_MINUTES * 60_000);
    return healOutboundEcho(tx, { ...input, since });
  }
  const turn = z
    .object({ generation: z.number().int(), messageId: z.uuid(), alertOwed: z.boolean() })
    .parse(rows[0]);
  await markSent(tx, input.conversationId, turn, input.externalMessageId);
  // Delivered means answered: a newer turn must not replay these messages.
  await settleGeneration(tx, input.conversationId, turn.generation, {
    keepPending: turn.alertOwed,
  });
  return true;
}
