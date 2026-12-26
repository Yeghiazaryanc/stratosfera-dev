import type { SendAttempt } from './agent-send-key';

/** What the composer has to tell the agent about the last send. */
export type SendNotice =
  | { kind: 'failed'; error: unknown }
  /** The server stored the reply, but nobody knows whether the customer got it. */
  | { kind: 'unconfirmed' };

/** The composer of one conversation. Outlives the thread it is shown in. */
export interface ReplyDraft {
  text: string;
  /** The last unfinished send. Kept on errors, so the same text keeps its key. */
  attempt: SendAttempt | null;
  sending: boolean;
  notice: SendNotice | null;
}

/** By conversation id. A conversation without an entry has an empty composer. */
export type ReplyDrafts = ReadonlyMap<string, ReplyDraft>;

export const EMPTY_DRAFT: ReplyDraft = { text: '', attempt: null, sending: false, notice: null };

function isEmpty(draft: ReplyDraft): boolean {
  return draft.text === '' && draft.attempt === null && !draft.sending && draft.notice === null;
}

/** Changes one conversation's draft; an entry with nothing left to remember is removed. */
export function updateDraft(
  drafts: ReplyDrafts,
  conversationId: string,
  patch: Partial<ReplyDraft>,
): ReplyDrafts {
  const next = new Map(drafts);
  const draft = { ...(drafts.get(conversationId) ?? EMPTY_DRAFT), ...patch };
  if (isEmpty(draft)) next.delete(conversationId);
  else next.set(conversationId, draft);
  return next;
}

/** The agent typed: an error about the previous text no longer applies. */
export function typed(draft: ReplyDraft, text: string): Partial<ReplyDraft> {
  return { text, ...(draft.notice?.kind === 'failed' && { notice: null }) };
}

/** The server answered with success: the draft and its key are done. */
export function settled(delivered: boolean): ReplyDraft {
  return delivered ? EMPTY_DRAFT : { ...EMPTY_DRAFT, notice: { kind: 'unconfirmed' } };
}
