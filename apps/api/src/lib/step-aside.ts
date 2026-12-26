/** How long a job steps aside when another job holds what it needs. */
export const STEP_ASIDE_DELAY_MS = 5_000;

/** Adds up to 40% (5-7 s for the default), so waiting jobs do not all come back at once. */
export function stepAsideDelayMs(
  baseMs: number = STEP_ASIDE_DELAY_MS,
  random: () => number = Math.random,
): number {
  return Math.round(baseMs * (1 + 0.4 * random()));
}
