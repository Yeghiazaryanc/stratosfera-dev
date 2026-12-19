import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ClientErrorCode } from '@/lib/api-client';
import { pingOutcomeOf } from '@/hooks/use-inbox-stream';
import {
  HIDDEN_GRACE_MS,
  type PingOutcome,
  RATE_LIMITED_MIN_DELAY_MS,
  type StreamHandlers,
  createInboxStreamController,
  reconnectDelayMs,
} from '@/lib/inbox-stream-controller';

/** Fake EventSource factory + visibility + ping, driven by the test. */
function harness(opts: { ping?: PingOutcome[] } = {}) {
  const opened: { handlers: StreamHandlers; closed: boolean }[] = [];
  const pings = [...(opts.ping ?? [])];
  let hidden = false;
  let resyncs = 0;
  const controller = createInboxStreamController({
    open(handlers) {
      const conn = { handlers, closed: false };
      opened.push(conn);
      return {
        close() {
          conn.closed = true;
        },
      };
    },
    ping: () => Promise.resolve(pings.shift() ?? 'ok'),
    isHidden: () => hidden,
    onResync() {
      resyncs += 1;
    },
    // No jitter: delays are exactly 1s, 2s, 4s …
    random: () => 0.5,
  });
  return {
    controller,
    opened,
    last: () => {
      const conn = opened.at(-1);
      if (conn === undefined) throw new Error('no connection opened');
      return conn;
    },
    setHidden(v: boolean) {
      hidden = v;
      controller.visibilityChanged();
    },
    resyncs: () => resyncs,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('reconnectDelayMs', () => {
  it('backs off exponentially with ±20% jitter, capped at 30s', () => {
    expect(reconnectDelayMs(0, () => 0.5)).toBe(1_000);
    expect(reconnectDelayMs(3, () => 0.5)).toBe(8_000);
    expect(reconnectDelayMs(10, () => 0.5)).toBe(30_000);
    expect(reconnectDelayMs(0, () => 0)).toBe(800);
    expect(reconnectDelayMs(0, () => 1)).toBe(1_200);
  });
});

describe('inbox stream controller', () => {
  it('reconnects with backoff after an error and resyncs once open', async () => {
    const h = harness();
    h.controller.start();
    h.last().handlers.onOpen();
    expect(h.resyncs()).toBe(0);

    h.last().handlers.onError();
    expect(h.last().closed).toBe(true);
    expect(h.controller.state()).toBe('backoff');
    await vi.advanceTimersByTimeAsync(999);
    expect(h.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.opened).toHaveLength(2);
    h.last().handlers.onOpen();
    expect(h.resyncs()).toBe(1);
    expect(h.controller.state()).toBe('open');
  });

  it('stops reconnecting when the ping says the session is gone', async () => {
    const h = harness({ ping: ['unauthenticated'] });
    h.controller.start();
    h.last().handlers.onError();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.opened).toHaveLength(1);
    expect(h.controller.state()).toBe('unauthenticated');
  });

  it('waits at least the rate-limit floor after a 429 ping, then retries', async () => {
    const h = harness({ ping: ['rate_limited', 'ok'] });
    h.controller.start();
    h.last().handlers.onError();
    await vi.advanceTimersByTimeAsync(1_000); // ping → rate_limited
    expect(h.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RATE_LIMITED_MIN_DELAY_MS - 1);
    expect(h.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.opened).toHaveLength(2);
  });

  describe('`replaced` event', () => {
    it('closes and never auto-reconnects while the tab stays put', async () => {
      const h = harness();
      h.controller.start();
      h.last().handlers.onOpen();
      h.last().handlers.onReplaced();
      expect(h.last().closed).toBe(true);
      expect(h.controller.state()).toBe('replaced');
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(h.opened).toHaveLength(1);
    });

    it('ignores a late error from the replaced stream (no backoff loop)', async () => {
      const h = harness();
      h.controller.start();
      const replaced = h.last();
      replaced.handlers.onReplaced();
      replaced.handlers.onError();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.opened).toHaveLength(1);
      expect(h.controller.state()).toBe('replaced');
    });

    it('reconnects once (with a resync) when the tab is focused or visible again', () => {
      const h = harness();
      h.controller.start();
      h.last().handlers.onReplaced();
      h.controller.focused();
      expect(h.opened).toHaveLength(2);
      h.last().handlers.onOpen();
      expect(h.resyncs()).toBe(1);
      h.controller.focused(); // already open: no extra stream
      expect(h.opened).toHaveLength(2);

      h.last().handlers.onReplaced();
      h.setHidden(true);
      h.setHidden(false);
      expect(h.opened).toHaveLength(3);
    });

    it('stays down while hidden even if focus fires', () => {
      const h = harness();
      h.controller.start();
      h.last().handlers.onReplaced();
      h.setHidden(true);
      h.controller.focused();
      expect(h.opened).toHaveLength(1);
    });
  });

  describe('hidden tab', () => {
    it('closes the stream after the grace period and resumes with a resync', async () => {
      const h = harness();
      h.controller.start();
      h.last().handlers.onOpen();
      h.setHidden(true);
      await vi.advanceTimersByTimeAsync(HIDDEN_GRACE_MS - 1);
      expect(h.last().closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.last().closed).toBe(true);
      expect(h.controller.state()).toBe('paused');

      h.setHidden(false);
      expect(h.opened).toHaveLength(2);
      h.last().handlers.onOpen();
      expect(h.resyncs()).toBe(1);
    });

    it('cancels the pause timer when the tab becomes visible before the grace period', async () => {
      const h = harness();
      h.controller.start();
      h.last().handlers.onOpen();
      h.setHidden(true);
      await vi.advanceTimersByTimeAsync(HIDDEN_GRACE_MS / 2);
      h.setHidden(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(HIDDEN_GRACE_MS);
      expect(h.last().closed).toBe(false);
      expect(h.opened).toHaveLength(1);
      expect(h.controller.state()).toBe('open');
    });

    it('cancels pending reconnect attempts while paused', async () => {
      const h = harness();
      h.controller.start();
      h.setHidden(true);
      await vi.advanceTimersByTimeAsync(HIDDEN_GRACE_MS - 500);
      h.last().handlers.onError(); // backoff timer (1s) pending
      await vi.advanceTimersByTimeAsync(500); // grace elapses first
      expect(h.controller.state()).toBe('paused');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.opened).toHaveLength(1);
    });
  });

  it('stop() closes the stream and clears every timer', async () => {
    const h = harness();
    h.controller.start();
    h.setHidden(true);
    h.last().handlers.onError();
    h.controller.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(HIDDEN_GRACE_MS * 2);
    expect(h.opened).toHaveLength(1);
    expect(h.controller.state()).toBe('stopped');
  });
});

describe('pingOutcomeOf', () => {
  const apiError = (status: number, code: ClientErrorCode) => new ApiError({ status, code, message: code });

  it('maps API errors to reconnect decisions', () => {
    expect(pingOutcomeOf(apiError(401, 'UNAUTHENTICATED'))).toBe('unauthenticated');
    expect(pingOutcomeOf(apiError(429, 'RATE_LIMITED'))).toBe('rate_limited');
    expect(pingOutcomeOf(apiError(0, 'NETWORK_ERROR'))).toBe('retry');
    expect(pingOutcomeOf(apiError(503, 'SERVICE_UNAVAILABLE'))).toBe('retry');
  });

  it('rethrows anything that is not an API error (a bug, not a network state)', () => {
    expect(() => pingOutcomeOf(new TypeError('boom'))).toThrow(TypeError);
  });
});
