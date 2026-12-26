import type { Prisma } from '@stratosfera/db';
import type { ReminderKind } from '@stratosfera/shared';
import { SEND_STALE_MS } from '../meta/outbound-message';

/**
 * At most one send per (booking, kind, start time), migration 0016. A row means
 * the reminder was, or may have been, sent. Every function runs inside the
 * caller's short tenant TX, never across the send itself.
 */
type Tx = Prisma.TransactionClient;

export interface ReminderKey {
  tenantId: string;
  bookingId: string;
  kind: ReminderKind;
  startAt: Date;
}

export type ReminderClaim =
  | 'claimed'
  /** Sent, or its unknown outcome is already recorded. */
  | 'already_sent'
  /** Another worker is sending it right now. */
  | 'in_flight'
  /** An interrupted send, recorded as AMBIGUOUS by this call: the caller alerts. */
  | 'interrupted';

function whereKey(key: ReminderKey) {
  return {
    tenantId: key.tenantId,
    bookingId: key.bookingId,
    kind: key.kind,
    startAt: key.startAt,
  };
}

const CLAIM_TRIES = 3;

/** `null`: this call inserted the claim. Otherwise the claim somebody else holds. */
async function insertOrRead(tx: Tx, key: ReminderKey, claimedAt: Date) {
  for (let i = 0; i < CLAIM_TRIES; i += 1) {
    // ON CONFLICT DO NOTHING: concurrent workers wait here and only one inserts.
    const { count } = await tx.bookingReminderSend.createMany({
      data: [{ ...whereKey(key), claimedAt }],
      skipDuplicates: true,
    });
    if (count === 1) return null;
    const existing = await tx.bookingReminderSend.findFirst({
      where: whereKey(key),
      select: { status: true, claimedAt: true },
    });
    if (existing !== null) return existing;
    // Released in between because Meta rejected that send: the reminder is still owed.
  }
  throw new Error('The reminder claim kept changing');
}

/**
 * Takes the claim, or tells why not. `isRerun`: BullMQ runs this job again after
 * a failure or a stall, so an open claim is the job's own interrupted send.
 */
export async function claimReminder(
  tx: Tx,
  key: ReminderKey,
  options: { isRerun: boolean; now: Date },
): Promise<ReminderClaim> {
  const existing = await insertOrRead(tx, key, options.now);
  if (existing === null) return 'claimed';
  if (existing.status !== 'SENDING') return 'already_sent';
  const stale = options.now.getTime() - existing.claimedAt.getTime() >= SEND_STALE_MS;
  if (!options.isRerun && !stale) return 'in_flight';
  return (await markReminderAmbiguous(tx, key)) ? 'interrupted' : 'already_sent';
}

/** Also corrects AMBIGUOUS, when a slow send finished after another run gave up on it. */
export async function markReminderSent(tx: Tx, key: ReminderKey): Promise<void> {
  await tx.bookingReminderSend.updateMany({
    where: { ...whereKey(key), status: { in: ['SENDING', 'AMBIGUOUS'] } },
    data: { status: 'SENT' },
  });
}

/** `false`: the outcome was already recorded, so nobody needs to be alerted again. */
export async function markReminderAmbiguous(tx: Tx, key: ReminderKey): Promise<boolean> {
  const { count } = await tx.bookingReminderSend.updateMany({
    where: { ...whereKey(key), status: 'SENDING' },
    data: { status: 'AMBIGUOUS' },
  });
  return count === 1;
}

/** Nothing was sent: the retry may claim again. Never removes a recorded outcome. */
export async function releaseReminder(tx: Tx, key: ReminderKey): Promise<void> {
  await tx.bookingReminderSend.deleteMany({ where: { ...whereKey(key), status: 'SENDING' } });
}
