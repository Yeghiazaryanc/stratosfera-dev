/**
 * Connection lifecycle of the Live Inbox SSE stream, free of React and of the
 * DOM so it can be unit-tested with fakes:
 *
 * - exponential backoff with ±20% jitter on errors; before reconnecting an
 *   authenticated ping runs (it refreshes an expired access cookie, which
 *   EventSource cannot do). An unauthenticated ping stops reconnecting; a
 *   rate-limited one waits at least `RATE_LIMITED_MIN_DELAY_MS`;
 * - `replaced` (the server closed this stream to make room for a newer tab):
 *   no auto-reconnect until the tab becomes visible / focused again, so six
 *   open tabs can never evict each other in a loop;
 * - a tab hidden longer than `hiddenGraceMs` closes its stream (and pending
 *   retries) and resumes, with a resync, once visible again. Becoming visible
 *   before the grace period cancels the pause timer.
 */

export const MAX_BACKOFF_MS = 30_000;
export const RATE_LIMITED_MIN_DELAY_MS = 5_000;
export const HIDDEN_GRACE_MS = 60_000;

export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** attempt);
  // ±20% jitter so many tabs do not reconnect in lockstep after a deploy.
  return Math.round(base * (0.8 + random() * 0.4));
}

/** Outcome of the pre-reconnect authenticated ping. */
export type PingOutcome = 'ok' | 'unauthenticated' | 'rate_limited' | 'retry';

export interface StreamHandlers {
  onOpen(): void;
  onError(): void;
  onReplaced(): void;
}

export interface StreamConnection {
  close(): void;
}

export interface InboxStreamControllerDeps {
  /** Opens the EventSource and wires the handlers. */
  open(handlers: StreamHandlers): StreamConnection;
  ping(signal: AbortSignal): Promise<PingOutcome>;
  isHidden(): boolean;
  /** Called after a reconnect / resume: events may have been missed. */
  onResync(): void;
  random?: () => number;
  hiddenGraceMs?: number;
}

export type InboxStreamState =
  | 'idle'
  | 'open'
  | 'connecting'
  | 'backoff'
  | 'paused'
  | 'replaced'
  | 'unauthenticated'
  | 'stopped';

export interface InboxStreamController {
  start(): void;
  stop(): void;
  /** Call on `visibilitychange`. */
  visibilityChanged(): void;
  /** Call on window `focus`. */
  focused(): void;
  state(): InboxStreamState;
}

export function createInboxStreamController(deps: InboxStreamControllerDeps): InboxStreamController {
  const random = deps.random ?? Math.random;
  const hiddenGraceMs = deps.hiddenGraceMs ?? HIDDEN_GRACE_MS;
  const controller = new AbortController();
  let state: InboxStreamState = 'idle';
  let connection: StreamConnection | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let needsResync = false;

  const halted = () => state === 'stopped' || state === 'unauthenticated';

  function closeConnection(): void {
    connection?.close();
    connection = null;
  }

  function clearRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function clearHidden(): void {
    if (hiddenTimer !== null) clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }

  function connect(): void {
    if (halted() || controller.signal.aborted) return;
    state = 'connecting';
    const conn = deps.open({
      onOpen() {
        if (connection !== conn) return;
        state = 'open';
        if (attempt > 0 || needsResync) deps.onResync();
        attempt = 0;
        needsResync = false;
      },
      onError() {
        if (connection !== conn) return;
        closeConnection();
        scheduleReconnect(0);
      },
      onReplaced() {
        if (connection !== conn) return;
        closeConnection();
        clearRetry();
        state = 'replaced';
        needsResync = true;
      },
    });
    connection = conn;
  }

  function scheduleReconnect(minDelayMs: number): void {
    if (halted() || state === 'paused' || state === 'replaced') return;
    state = 'backoff';
    const delay = Math.max(minDelayMs, reconnectDelayMs(attempt, random));
    attempt += 1;
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void pingThenConnect();
    }, delay);
  }

  async function pingThenConnect(): Promise<void> {
    const outcome = await deps.ping(controller.signal);
    // Paused / replaced / stopped while the ping was in flight.
    if (state !== 'backoff') return;
    switch (outcome) {
      case 'ok':
        connect();
        return;
      case 'unauthenticated':
        state = 'unauthenticated';
        return;
      case 'rate_limited':
        scheduleReconnect(RATE_LIMITED_MIN_DELAY_MS);
        return;
      case 'retry':
        scheduleReconnect(0);
        return;
    }
  }

  function resume(): void {
    if (state !== 'paused' && state !== 'replaced') return;
    attempt = 0;
    needsResync = true;
    connect();
  }

  function visibilityChanged(): void {
    if (halted()) return;
    if (deps.isHidden()) {
      if (hiddenTimer !== null || state === 'paused' || state === 'replaced') return;
      hiddenTimer = setTimeout(() => {
        hiddenTimer = null;
        if (halted() || state === 'replaced') return;
        clearRetry();
        closeConnection();
        state = 'paused';
        needsResync = true;
      }, hiddenGraceMs);
      return;
    }
    clearHidden();
    resume();
  }

  return {
    start() {
      if (state !== 'idle') return;
      connect();
      if (deps.isHidden()) visibilityChanged();
    },

    stop() {
      state = 'stopped';
      controller.abort();
      clearRetry();
      clearHidden();
      closeConnection();
    },

    visibilityChanged,

    focused() {
      if (halted() || deps.isHidden()) return;
      clearHidden();
      resume();
    },

    state: () => state,
  };
}
