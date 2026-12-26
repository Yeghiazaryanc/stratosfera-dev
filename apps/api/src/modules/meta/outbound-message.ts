import type { Prisma } from '@stratosfera/db';
import { z } from 'zod';

/**
 * Messages sent once, outside an AI turn: agent replies, reminders, follow-ups
 * and review requests. The row is stored as QUEUED before the Graph call, so a
 * lost outcome can never lead to a second send:
 *
 * QUEUED → SENT | FAILED (outcome unknown), or deleted (Meta rejected it).
 *
 * Every transition is conditional, because Meta's echo may record the send first.
 * Every function runs inside the caller's short tenant TX, never across the call.
 */
type Tx = Prisma.TransactionClient;

export const OUTBOUND_KINDS = ['reminder', 'follow_up', 'review'] as const;
export type OutboundKind = (typeof OUTBOUND_KINDS)[number];

/**
 * A send still open after this long was interrupted: its outcome is unknown.
 * Must stay well above META_HTTP_TIMEOUT_MS.
 */
export const SEND_STALE_MS = 60_000;

const OutboundMetadataSchema = z.object({ outboundKind: z.enum(OUTBOUND_KINDS) });

/**
 * Take it before changing both a message and its conversation: the echo handler
 * locks the conversation first, so the other order could deadlock.
 */
export async function lockConversationRow(tx: Tx, conversationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
}

/** Records a confirmed send. A no-op when the echo recorded it first. */
export async function markMessageSent(
  tx: Tx,
  messageId: string,
  externalMessageId: string,
): Promise<void> {
  await tx.message.updateMany({
    where: { id: messageId, deliveryStatus: { not: 'SENT' } },
    data: { deliveryStatus: 'SENT', externalMessageId },
  });
}

/** Records an unknown outcome. `false`: Meta's echo already proved the delivery. */
export async function markMessageUnconfirmed(tx: Tx, messageId: string): Promise<boolean> {
  const { count } = await tx.message.updateMany({
    where: { id: messageId, deliveryStatus: 'QUEUED', externalMessageId: null },
    data: { deliveryStatus: 'FAILED' },
  });
  return count === 1;
}

/** Removes a message Meta provably rejected: the customer never got it. */
export async function discardRejectedMessage(tx: Tx, messageId: string): Promise<void> {
  await tx.message.deleteMany({
    where: { id: messageId, deliveryStatus: 'QUEUED', externalMessageId: null },
  });
}

/** Like `GREATEST(last_message_at, at)`: a newer message keeps its place. */
export async function advanceLastMessageAt(
  tx: Tx,
  conversationId: string,
  at: Date,
): Promise<void> {
  await tx.conversation.updateMany({
    where: { id: conversationId, lastMessageAt: { lt: at } },
    data: { lastMessageAt: at },
  });
}

/**
 * Recognises Meta's echo of one of these messages while its outcome is not
 * recorded (yet). Exact text, same conversation, recent attempt only. Of several
 * identical messages, the running send that has waited longest is echoed first; one
 * that was interrupted or has an unknown outcome only counts when none is running.
 */
export async function healOutboundEcho(
  tx: Tx,
  input: {
    tenantId: string;
    conversationId: string;
    text: string;
    externalMessageId: string;
    since: Date;
  },
): Promise<boolean> {
  const { tenantId, conversationId } = input;
  const where = {
    tenantId,
    conversationId,
    externalMessageId: null,
    body: input.text,
    createdAt: { gte: input.since },
    OR: [
      { senderType: 'AGENT' },
      ...OUTBOUND_KINDS.map((kind) => ({
        senderType: 'AI' as const,
        mediaMetadata: { path: ['outboundKind'], equals: kind },
      })),
    ],
  } satisfies Prisma.MessageWhereInput;
  const select = { id: true, createdAt: true } satisfies Prisma.MessageSelect;
  const message =
    (await tx.message.findFirst({
      where: {
        ...where,
        deliveryStatus: 'QUEUED',
        createdAt: { gte: new Date(Math.max(input.since.getTime(), Date.now() - SEND_STALE_MS)) },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select,
    })) ??
    (await tx.message.findFirst({
      where: { ...where, deliveryStatus: { in: ['QUEUED', 'FAILED'] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
    }));
  if (message === null) return false;
  const { count } = await tx.message.updateMany({
    where: { id: message.id, tenantId, externalMessageId: null },
    data: { deliveryStatus: 'SENT', externalMessageId: input.externalMessageId },
  });
  if (count === 0) return false;
  await advanceLastMessageAt(tx, conversationId, message.createdAt);
  return true;
}

/** What staff see: an interrupted send must not look like it is still running. */
export function visibleDeliveryStatus<S extends string>(
  row: { senderType: string; deliveryStatus: S; mediaMetadata: unknown; createdAt: Date },
  nowMs: number,
): S | 'FAILED' {
  if (row.deliveryStatus !== 'QUEUED') return row.deliveryStatus;
  // An AI turn's draft may wait for its retry much longer than this.
  const sentOnce =
    row.senderType === 'AGENT' || OutboundMetadataSchema.safeParse(row.mediaMetadata).success;
  return sentOnce && nowMs - row.createdAt.getTime() >= SEND_STALE_MS
    ? 'FAILED'
    : row.deliveryStatus;
}
