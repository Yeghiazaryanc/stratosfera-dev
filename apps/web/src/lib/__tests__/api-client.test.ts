import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError, REFRESH_TIMEOUT_MS, apiJson, setSessionExpiredHandler } from '../api-client';

const REFRESH = '/api/v1/auth/refresh';
const OkSchema = z.object({ ok: z.literal(true) });
const load = (path = '/api/v1/thing') => apiJson(path, OkSchema);

/** What the next refresh request does; data requests are 401 until one succeeded. */
let refresh: (signal: AbortSignal | null) => Promise<Response>;
let refreshCalls = 0;
let signedIn = false;
const expired = vi.fn();

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

/** Never answers; settles only when the client aborts it. */
function hang(signal: AbortSignal | null): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(new DOMException('timed out', 'TimeoutError'));
    });
  });
}

async function apiErrorOf(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err: unknown) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error('expected an ApiError');
}

/** Web Locks stand-in: exclusive per name, released when the callback settles. */
function createLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  const names: string[] = [];
  return {
    names,
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      names.push(name);
      const result = tail.then(callback);
      tail = result.catch(() => undefined);
      return result;
    },
  };
}

beforeEach(() => {
  refreshCalls = 0;
  signedIn = false;
  refresh = () => {
    signedIn = true;
    return Promise.resolve(new Response(null, { status: 204 }));
  };
  expired.mockReset();
  setSessionExpiredHandler(expired);
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    if (path !== REFRESH) return Promise.resolve(json(signedIn ? 200 : 401, { ok: true }));
    refreshCalls += 1;
    return refresh(init.signal ?? null);
  });
});

afterEach(() => {
  setSessionExpiredHandler(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['with', 'without'])('session refresh %s Web Locks', (mode) => {
  let locks: ReturnType<typeof createLocks>;

  beforeEach(() => {
    locks = createLocks();
    vi.stubGlobal('navigator', mode === 'with' ? { locks } : {});
  });

  it('refreshes once for parallel requests and retries them', async () => {
    const results = await Promise.all([load('/a'), load('/b'), load('/c')]);
    expect(results).toHaveLength(3);
    expect(refreshCalls).toBe(1);
    expect(locks.names).toEqual(mode === 'with' ? ['stratosfera-session-refresh'] : []);
    expect(expired).not.toHaveBeenCalled();
  });

  it('signs out only when the refresh is answered with 401', async () => {
    refresh = () => Promise.resolve(json(401, {}));
    expect((await apiErrorOf(load())).status).toBe(401);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500, 503])('stays signed in when the refresh is answered with %i', async (s) => {
    refresh = () => Promise.resolve(json(s, {}));
    expect((await apiErrorOf(load())).status).toBe(s);
    expect(expired).not.toHaveBeenCalled();
  });

  it('stays signed in when the network is down', async () => {
    refresh = () => Promise.reject(new TypeError('fetch failed'));
    expect((await apiErrorOf(load())).code).toBe('NETWORK_ERROR');
    expect(expired).not.toHaveBeenCalled();
  });

  it('aborts a hung refresh and lets the next one run', async () => {
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const succeed = refresh;
    refresh = hang;
    const failed = apiErrorOf(load());
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });
    expect(timeoutSpy).toHaveBeenCalledWith(REFRESH_TIMEOUT_MS);
    timeout.abort();
    expect((await failed).code).toBe('NETWORK_ERROR');
    expect(expired).not.toHaveBeenCalled();

    timeoutSpy.mockRestore();
    refresh = succeed;
    await expect(load()).resolves.toEqual({ ok: true });
  });
});

it('starts the refresh timeout only once the cross-tab lock is granted', async () => {
  const locks = createLocks();
  vi.stubGlobal('navigator', { locks });
  const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
  let releaseOtherTab: () => void = () => undefined;
  const otherTab = locks.request(
    'other-tab',
    () =>
      new Promise<void>((resolve) => {
        releaseOtherTab = resolve;
      }),
  );
  const pending = load();
  await vi.waitFor(() => {
    expect(locks.names).toHaveLength(2);
  });
  expect(timeoutSpy).not.toHaveBeenCalled();
  expect(refreshCalls).toBe(0);
  releaseOtherTab();
  await otherTab;
  await expect(pending).resolves.toEqual({ ok: true });
  expect(timeoutSpy).toHaveBeenCalledTimes(1);
});
