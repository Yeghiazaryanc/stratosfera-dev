import type { PaddleEnvironment } from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import {
  type BillingProvider,
  BillingProviderError,
  type CheckoutOutcome,
  type LinkedSubscription,
} from './billing-provider';

export const PADDLE_HTTP_TIMEOUT_MS = 15_000;

export const PADDLE_API_BASE: Readonly<Record<PaddleEnvironment, string>> = {
  sandbox: 'https://sandbox-api.paddle.com',
  production: 'https://api.paddle.com',
};

export interface PaddleFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type PaddleFetchFn = (
  url: string,
  init: {
    method: 'POST' | 'PATCH';
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<PaddleFetchResponse>;

const PortalSessionSchema = z.object({
  data: z.object({
    urls: z.object({ general: z.object({ overview: z.url() }) }),
  }),
});

export interface PaddleBillingProviderOptions {
  apiKey: string;
  environment: PaddleEnvironment;
  logger: Logger;
  fetchFn?: PaddleFetchFn;
  timeoutMs?: number;
}

/**
 * Paddle Billing v2 REST client (native fetch, injected for tests). Checkout
 * itself happens in Paddle.js on the client; the server only changes, cancels
 * and opens the portal for an already linked subscription.
 */
export class PaddleBillingProvider implements BillingProvider {
  readonly mode = 'paddle' as const;
  private readonly fetchFn: PaddleFetchFn;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: PaddleBillingProviderOptions) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? PADDLE_HTTP_TIMEOUT_MS;
    this.baseUrl = PADDLE_API_BASE[options.environment];
  }

  private async request(
    method: 'POST' | 'PATCH',
    path: string,
    body: unknown,
    correlationId: string,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let res: PaddleFetchResponse;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: timeout,
      });
    } catch (err: unknown) {
      const kind = timeout.aborted ? 'timeout' : 'network';
      this.options.logger.warn(
        { provider: 'paddle', kind, correlationId },
        'paddle request failed',
      );
      throw new BillingProviderError(kind, null, { cause: err });
    }
    if (!res.ok) {
      const kind =
        res.status >= 400 && res.status < 500 && res.status !== 429 ? 'rejected' : 'upstream';
      this.options.logger.warn(
        { provider: 'paddle', status: res.status, kind, correlationId },
        'paddle rejected',
      );
      throw new BillingProviderError(kind, res.status);
    }
    try {
      return await res.json();
    } catch (err: unknown) {
      throw new BillingProviderError('invalid_response', res.status, { cause: err });
    }
  }

  checkout(): Promise<CheckoutOutcome> {
    // Paddle.js opens the overlay with the server-built parameters.
    return Promise.resolve({ kind: 'overlay' });
  }

  async changePlan(sub: LinkedSubscription, priceId: string, correlationId: string): Promise<void> {
    await this.request(
      'PATCH',
      `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
      {
        items: [{ price_id: priceId, quantity: 1 }],
        proration_billing_mode: 'prorated_immediately',
      },
      correlationId,
    );
  }

  async cancelAtPeriodEnd(sub: LinkedSubscription, correlationId: string): Promise<void> {
    await this.request(
      'POST',
      `/subscriptions/${encodeURIComponent(sub.subscriptionId)}/cancel`,
      { effective_from: 'next_billing_period' },
      correlationId,
    );
  }

  async portalUrl(sub: LinkedSubscription, correlationId: string): Promise<string> {
    const body = await this.request(
      'POST',
      `/customers/${encodeURIComponent(sub.customerId)}/portal-sessions`,
      { subscription_ids: [sub.subscriptionId] },
      correlationId,
    );
    const parsed = PortalSessionSchema.safeParse(body);
    if (!parsed.success) throw new BillingProviderError('invalid_response', 200);
    return parsed.data.data.urls.general.overview;
  }
}
