import { randomUUID } from 'node:crypto';
import type { PaddleSubscriptionData } from '@stratosfera/shared';
import {
  type BillingProvider,
  BillingProviderError,
  type CheckoutInput,
  type CheckoutOutcome,
  type CheckoutState,
  type LinkedSubscription,
} from './billing-provider';
import type { PaddleIngestResult } from './paddle-webhook';
import { signPaddlePayload } from './paddle-signature';

/** Delivers a signed raw event through the real webhook ingestion path. */
export type SignedEventSink = (
  rawBody: Buffer,
  signature: string,
  correlationId: string,
) => Promise<PaddleIngestResult>;

export interface MockBillingProviderOptions {
  webhookSecret: string;
  deliver: SignedEventSink;
  now: () => Date;
}

function addMonthUtc(date: Date): Date {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

function compactId(tenantId: string): string {
  return tenantId.replaceAll('-', '');
}

/**
 * Local demo / test billing: instant self-service plan switching without
 * Paddle. Every change is a Paddle-shaped event signed with the webhook secret
 * and ingested exactly like a real notification (verification never bypassed).
 */
export class MockBillingProvider implements BillingProvider {
  readonly mode = 'mock' as const;

  constructor(private readonly options: MockBillingProviderOptions) {}

  private async emit(
    eventType: 'subscription.activated' | 'subscription.updated',
    data: PaddleSubscriptionData,
    correlationId: string,
  ): Promise<void> {
    const now = this.options.now();
    const raw = Buffer.from(
      JSON.stringify({
        event_id: `evt_mock_${randomUUID()}`,
        event_type: eventType,
        occurred_at: now.toISOString(),
        data,
      }),
      'utf8',
    );
    const signature = signPaddlePayload(raw, this.options.webhookSecret, now.getTime() / 1000);
    const result = await this.options.deliver(raw, signature, correlationId);
    if (result.status !== 'applied') {
      throw new BillingProviderError('rejected', null, {
        cause: new Error(`mock event not applied (${result.status})`),
      });
    }
  }

  private period(sub: LinkedSubscription | null): { starts_at: string; ends_at: string } {
    const currentStart = sub?.currentPeriodStart ?? null;
    const currentEnd = sub?.currentPeriodEnd ?? null;
    if (currentStart !== null && currentEnd !== null) {
      return { starts_at: currentStart.toISOString(), ends_at: currentEnd.toISOString() };
    }
    const start = this.options.now();
    return { starts_at: start.toISOString(), ends_at: addMonthUtc(start).toISOString() };
  }

  async checkout(input: CheckoutInput): Promise<CheckoutOutcome> {
    const id = compactId(input.tenantId);
    await this.emit(
      'subscription.activated',
      {
        id: `sub_mock_${id}`,
        status: 'active',
        customer_id: `ctm_mock_${id}`,
        items: [{ price: { id: input.priceId } }],
        current_billing_period: this.period(null),
        scheduled_change: null,
        custom_data: input.customData,
      },
      input.correlationId,
    );
    return { kind: 'applied' };
  }

  /** Mock checkouts apply at once, so nothing stays open. */
  checkoutState(): Promise<CheckoutState> {
    return Promise.resolve('gone');
  }

  cancelCheckout(): Promise<void> {
    return Promise.resolve();
  }

  subscriptionEnded(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async changePlan(sub: LinkedSubscription, priceId: string, correlationId: string): Promise<void> {
    await this.emit(
      'subscription.updated',
      {
        id: sub.subscriptionId,
        status: 'active',
        customer_id: sub.customerId,
        items: [{ price: { id: priceId } }],
        current_billing_period: this.period(sub),
        scheduled_change: null,
        custom_data: null,
      },
      correlationId,
    );
  }

  async cancelAtPeriodEnd(sub: LinkedSubscription, correlationId: string): Promise<void> {
    const period = this.period(sub);
    await this.emit(
      'subscription.updated',
      {
        id: sub.subscriptionId,
        status: 'active',
        customer_id: sub.customerId,
        items: [{ price: { id: sub.priceId } }],
        current_billing_period: period,
        scheduled_change: { action: 'cancel', effective_at: period.ends_at },
        custom_data: null,
      },
      correlationId,
    );
  }

  portalUrl(): Promise<null> {
    return Promise.resolve(null);
  }
}
