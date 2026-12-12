import { describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { BillingProviderError, type LinkedSubscription } from '../modules/billing/billing-provider';
import {
  PaddleBillingProvider,
  type PaddleFetchFn,
} from '../modules/billing/paddle-billing-provider';

const logger = createLogger({ level: 'silent' });
const SUB: LinkedSubscription = {
  tenantId: '7b0c2f7e-2a7e-4f43-8a8c-0f5f1f8a4b11',
  subscriptionId: 'sub_01h',
  customerId: 'ctm_01h',
  priceId: 'pri_pro',
  currentPeriodStart: null,
  currentPeriodEnd: null,
};

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(respond: (req: Captured) => { status: number; body?: unknown } | Error): {
  fetchFn: PaddleFetchFn;
  requests: Captured[];
} {
  const requests: Captured[] = [];
  const fetchFn: PaddleFetchFn = (url, init) => {
    const req: Captured = {
      url,
      method: init.method,
      headers: init.headers,
      body: JSON.parse(init.body),
    };
    requests.push(req);
    const out = respond(req);
    if (out instanceof Error) return Promise.reject(out);
    return Promise.resolve({
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      json: () => Promise.resolve(out.body ?? {}),
    });
  };
  return { fetchFn, requests };
}

function provider(fetchFn: PaddleFetchFn, environment: 'sandbox' | 'production' = 'sandbox') {
  return new PaddleBillingProvider({
    apiKey: 'pdl_sdbx_apikey_secret',
    environment,
    logger,
    fetchFn,
  });
}

describe('PaddleBillingProvider', () => {
  it('changes the plan in place with immediate proration (sandbox base URL, bearer auth)', async () => {
    const { fetchFn, requests } = fakeFetch(() => ({ status: 200, body: { data: {} } }));
    await provider(fetchFn).changePlan(SUB, 'pri_vip', 'corr-1');
    expect(requests).toEqual([
      {
        url: 'https://sandbox-api.paddle.com/subscriptions/sub_01h',
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer pdl_sdbx_apikey_secret',
          'Content-Type': 'application/json',
        },
        body: {
          items: [{ price_id: 'pri_vip', quantity: 1 }],
          proration_billing_mode: 'prorated_immediately',
        },
      },
    ]);
  });

  it('schedules cancellation at the next billing period (production base URL)', async () => {
    const { fetchFn, requests } = fakeFetch(() => ({ status: 200, body: { data: {} } }));
    await provider(fetchFn, 'production').cancelAtPeriodEnd(SUB, 'corr-2');
    expect(requests[0]).toMatchObject({
      url: 'https://api.paddle.com/subscriptions/sub_01h/cancel',
      method: 'POST',
      body: { effective_from: 'next_billing_period' },
    });
  });

  it('returns the customer portal overview URL', async () => {
    const { fetchFn, requests } = fakeFetch(() => ({
      status: 201,
      body: { data: { urls: { general: { overview: 'https://customer-portal.paddle.com/x' } } } },
    }));
    await expect(provider(fetchFn).portalUrl(SUB, 'corr-3')).resolves.toBe(
      'https://customer-portal.paddle.com/x',
    );
    expect(requests[0]).toMatchObject({
      url: 'https://sandbox-api.paddle.com/customers/ctm_01h/portal-sessions',
      body: { subscription_ids: ['sub_01h'] },
    });
  });

  it('url-encodes ids from the database into the path', async () => {
    const { fetchFn, requests } = fakeFetch(() => ({ status: 200 }));
    await provider(fetchFn).changePlan({ ...SUB, subscriptionId: 'sub/../x' }, 'pri', 'c');
    expect(requests[0]?.url).toBe('https://sandbox-api.paddle.com/subscriptions/sub%2F..%2Fx');
  });

  it.each([
    [400, 'rejected'],
    [404, 'rejected'],
    [429, 'upstream'],
    [503, 'upstream'],
  ] as const)('maps HTTP %i to a typed %s error', async (status, kind) => {
    const { fetchFn } = fakeFetch(() => ({ status }));
    const err = await provider(fetchFn)
      .cancelAtPeriodEnd(SUB, 'c')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingProviderError);
    expect(err).toMatchObject({ kind, httpStatus: status });
    // Never leaks the API key.
    expect(String(err)).not.toContain('pdl_sdbx_apikey_secret');
  });

  it('maps network failures and timeouts', async () => {
    const network = fakeFetch(() => new TypeError('fetch failed'));
    await expect(provider(network.fetchFn).changePlan(SUB, 'p', 'c')).rejects.toMatchObject({
      kind: 'network',
    });

    const hanging: PaddleFetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'TimeoutError'));
        });
      });
    const slow = new PaddleBillingProvider({
      apiKey: 'k',
      environment: 'sandbox',
      logger,
      fetchFn: hanging,
      timeoutMs: 20,
    });
    await expect(slow.changePlan(SUB, 'p', 'c')).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('rejects an unexpected portal response shape', async () => {
    const { fetchFn } = fakeFetch(() => ({ status: 200, body: { data: { urls: {} } } }));
    await expect(provider(fetchFn).portalUrl(SUB, 'c')).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('checkout is a client-side Paddle.js overlay (no server call)', async () => {
    const { fetchFn, requests } = fakeFetch(() => ({ status: 200 }));
    await expect(provider(fetchFn).checkout()).resolves.toEqual({ kind: 'overlay' });
    expect(requests).toHaveLength(0);
  });
});
