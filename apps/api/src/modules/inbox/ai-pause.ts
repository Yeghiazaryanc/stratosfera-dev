import type { AiPauseKind, ConversationMode, HandoffReason } from '@stratosfera/shared';

/**
 * AI pause state machine (pure; every writer goes through it).
 *
 * | State      | mode  | aiPausedUntil |
 * |------------|-------|---------------|
 * | AI active  | AI    | null          |
 * | Timed      | HUMAN | t             |
 * | Permanent  | HUMAN | null          |
 *
 * A human reply starts or extends a timed pause, but never downgrades a
 * permanent handover. Explicit takeover / escalation upgrades to permanent.
 */
export interface PauseState {
  mode: ConversationMode;
  aiPausedUntil: Date | null;
}

export interface PauseUpdate {
  mode: ConversationMode;
  aiPausedUntil: Date | null;
  handoffReason: HandoffReason | null;
  humanTakeoverAt: Date | null;
}

export type HumanReplySource = 'inbox_reply' | 'coexistence_echo';

export type PauseTransition =
  /** Write `update`, then (re)schedule the resume job at `until`. */
  | { kind: 'paused' | 'extended'; update: PauseUpdate; until: Date }
  /** Permanent handover stays as is (no job, no write). */
  | { kind: 'unchanged' };

export function pauseKindOf(state: PauseState): AiPauseKind | null {
  if (state.mode === 'AI') return null;
  return state.aiPausedUntil === null ? 'permanent' : 'timed';
}

const REASON_BY_SOURCE: Record<HumanReplySource, HandoffReason> = {
  inbox_reply: 'human_reply_pause',
  coexistence_echo: 'coexistence_phone_reply',
};

/** A human reply (Live Inbox or Meta echo) at `now` with a `minutes` pause. */
export function onHumanReply(
  state: PauseState,
  input: { now: Date; minutes: number; source: HumanReplySource; takeoverAt: Date | null },
): PauseTransition {
  if (pauseKindOf(state) === 'permanent') return { kind: 'unchanged' };
  const candidate = new Date(input.now.getTime() + input.minutes * 60_000);
  if (state.mode === 'HUMAN' && state.aiPausedUntil !== null) {
    // Extend only: a reply never shortens an existing pause.
    const until = candidate > state.aiPausedUntil ? candidate : state.aiPausedUntil;
    return {
      kind: 'extended',
      until,
      update: {
        mode: 'HUMAN',
        aiPausedUntil: until,
        handoffReason: REASON_BY_SOURCE[input.source],
        humanTakeoverAt: input.takeoverAt ?? input.now,
      },
    };
  }
  return {
    kind: 'paused',
    until: candidate,
    update: {
      mode: 'HUMAN',
      aiPausedUntil: candidate,
      handoffReason: REASON_BY_SOURCE[input.source],
      humanTakeoverAt: input.now,
    },
  };
}

/** Explicit takeover / AI escalation: permanent from any state (also upgrades a timed pause). */
export function onPermanentHandover(reason: HandoffReason, now: Date): PauseUpdate {
  return { mode: 'HUMAN', aiPausedUntil: null, handoffReason: reason, humanTakeoverAt: now };
}

/** Manual "Resume AI" or auto-resume. */
export function onResume(): PauseUpdate {
  return { mode: 'AI', aiPausedUntil: null, handoffReason: null, humanTakeoverAt: null };
}

/** Timed pause whose end has passed (the lazy inbound fallback resumes it). */
export function isPauseExpired(state: PauseState, now: Date): boolean {
  return state.mode === 'HUMAN' && state.aiPausedUntil !== null && state.aiPausedUntil <= now;
}
