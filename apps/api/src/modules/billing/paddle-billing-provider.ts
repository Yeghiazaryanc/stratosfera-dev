import type { PaddleEnvironment } from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import {
  type BillingProvider,
  BillingProviderError,
  type CheckoutInput,
  type CheckoutOutcome,
  type CheckoutState,
  type LinkedSubscription,
} from './billing-provider';

export const PADDLE_HTTP_TIMEOUT_MS = 15_000;
/** One checkout can need several calls in a row, so each gets less time. */
export const PADDLE_CHECKOUT_TIMEOUT_MS = 10_000;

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
    method: 'GET' | 'POST' | 'PATCH';
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
  },
) => Promise<PaddleFetchResponse>;

const TransactionSchema = z.object({
  data: z.object({ id: z.string().min(1).max(100), status: z.string() }),
});
const SubscriptionStateSchema = z.object({ data: z.object({ status: z.string() }) });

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
  checkoutTimeoutMs?: number;
}

/**
 * Paddle Billing v2 REST client (native fetch, injected for tests). The server
 * creates the checkout transaction; the customer pays it in Paddle.js.
 */
export class PaddleBillingProvider implements BillingProvider {
  readonly mode = 'paddle' as const;
  private readonly fetchFn: PaddleFetchFn;
  private readonly timeoutMs: number;
  private readonly checkoutTimeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: PaddleBillingProviderOptions) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? PADDLE_HTTP_TIMEOUT_MS;
    this.checkoutTimeoutMs = options.checkoutTimeoutMs ?? PADDLE_CHECKOUT_TIMEOUT_MS;
    this.baseUrl = PADDLE_API_BASE[options.environment];
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body: unknown,
    correlationId: string,
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: PaddleFetchResponse;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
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

  /** GET that answers `null` for 404. */
  private async read(path: string, correlationId: string): Promise<unknown> {
    try {
      return await this.request('GET', path, undefined, correlationId, this.checkoutTimeoutMs);
    } catch (err: unknown) {
      if (err instanceof BillingProviderError && err.httpStatus === 404) return null;
      throw err;
    }
  }

  async checkout(input: CheckoutInput): Promise<CheckoutOutcome> {
    const body = await this.request(
      'POST',
      '/transactions',
      {
        items: [{ price_id: input.priceId, quantity: 1 }],
        // Paid in the overlay only: Paddle must never send an invoice for it.
        collection_mode: 'automatic',
        // Paddle copies it to the subscription; the webhook links the tenant by it.
        custom_data: input.customData,
      },
      input.correlationId,
      this.checkoutTimeoutMs,
    );
    const parsed = TransactionSchema.safeParse(body);
    if (!parsed.success) throw new BillingProviderError('invalid_response', 201);
    return { kind: 'overlay', transactionId: parsed.data.data.id };
  }

  async checkoutState(transactionId: string, correlationId: string): Promise<CheckoutState> {
    const body = await this.read(
      `/transactions/${encodeURIComponent(transactionId)}`,
      correlationId,
    );
    if (body === null) return 'gone';
    const parsed = TransactionSchema.safeParse(body);
    if (!parsed.success) throw new BillingProviderError('invalid_response', 200);
    switch (parsed.data.data.status) {
      case 'draft':
      case 'ready':
        return 'open';
      case 'canceled':
        return 'gone';
      default:
        return 'paid';
    }
  }

  async cancelCheckout(transactionId: string, correlationId: string): Promise<void> {
    await this.request(
      'PATCH',
      `/transactions/${encodeURIComponent(transactionId)}`,
      { status: 'canceled' },
      correlationId,
      this.checkoutTimeoutMs,
    );
  }

  async subscriptionEnded(subscriptionId: string, correlationId: string): Promise<boolean> {
    const body = await this.read(
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      correlationId,
    );
    if (body === null) return true;
    const parsed = SubscriptionStateSchema.safeParse(body);
    if (!parsed.success) throw new BillingProviderError('invalid_response', 200);
    return parsed.data.data.status === 'canceled';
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
