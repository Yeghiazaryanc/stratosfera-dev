import { toLocalTime } from '@stratosfera/shared';

/**
 * Hard cap on slots handed to the model per check_availability call. Small
 * models ignore "offer 2 options" prompts when given a long list, so the cap
 * is enforced on the tool output itself.
 */
export const MAX_SUGGESTED_SLOTS = 2;

/** Optional local-time (`HH:mm`) window; `afterTime` / `beforeTime` are inclusive. */
export interface SlotWindow {
  preferredTime?: string | undefined;
  afterTime?: string | undefined;
  beforeTime?: string | undefined;
}

export interface SlotSuggestion<T> {
  /** At most `MAX_SUGGESTED_SLOTS`, chronological. */
  suggested: T[];
  /** Free slots inside the window (before the cap). */
  matchingCount: number;
}

function minutesOf(hhmm: string): number {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/**
 * Picks at most 2 slots to offer (pure; `slots` must be chronological):
 * - filters by the inclusive `afterTime` / `beforeTime` window (an inverted
 *   window matches nothing);
 * - with `preferredTime`: the 2 closest slots, ties going to the earlier slot;
 * - otherwise: ≤ 2 matching slots are all returned; with ≥ 3, the first slot
 *   plus a well-spaced one (closest to the middle of the window, never the
 *   adjacent slot, ties to the earlier one).
 */
export function suggestSlots<T extends { startAt: string }>(
  slots: readonly T[],
  window: SlotWindow,
  timezone: string,
): SlotSuggestion<T> {
  const after = window.afterTime === undefined ? -Infinity : minutesOf(window.afterTime);
  const before = window.beforeTime === undefined ? Infinity : minutesOf(window.beforeTime);
  const timed = slots
    .map((slot, index) => ({
      slot,
      index,
      minutes: minutesOf(toLocalTime(new Date(slot.startAt), timezone)),
    }))
    .filter((s) => s.minutes >= after && s.minutes <= before);

  if (window.preferredTime !== undefined) {
    const target = minutesOf(window.preferredTime);
    const closest = [...timed]
      .sort((a, b) => Math.abs(a.minutes - target) - Math.abs(b.minutes - target) || a.index - b.index)
      .slice(0, MAX_SUGGESTED_SLOTS)
      .sort((a, b) => a.index - b.index);
    return { suggested: closest.map((s) => s.slot), matchingCount: timed.length };
  }

  const [first, ...rest] = timed;
  const last = timed.at(-1);
  if (first === undefined || last === undefined || timed.length <= MAX_SUGGESTED_SLOTS) {
    return { suggested: timed.map((s) => s.slot), matchingCount: timed.length };
  }
  const middle = (first.minutes + last.minutes) / 2;
  let spaced = rest[1] ?? last;
  for (const candidate of rest.slice(1)) {
    if (Math.abs(candidate.minutes - middle) < Math.abs(spaced.minutes - middle)) spaced = candidate;
  }
  return { suggested: [first.slot, spaced.slot], matchingCount: timed.length };
}
