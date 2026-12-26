import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  CheckoutResponseSchema,
  ErrorResponseSchema,
  type PaddleTenantLink,
  type PlanTier,
  type SubscriptionStatus,
} from '@stratosfera/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type BillingProvider,
  BillingProviderError,
  type CheckoutInput,
  type CheckoutOutcome,
  type CheckoutState,
  type LinkedSubscription,
  MOCK_PRICE_IDS,
} from '../modules/billing/billing-provider';
import { signPaddlePayload } from '../modules/billing/paddle-signature';
import {
  TEST_BILLING_RUNTIME,
  TEST_PADDLE_WEBHOOK_SECRET,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
} from './helpers/test-app';

interface FakeTransaction {
  tenantId: string;
  priceId: string;
  state: CheckoutState;
  customData: PaddleTenantLink;
}

const timeout = () => new BillingProviderError('timeout', null);
const refused = () => new BillingProviderError('rejected', 409);

/** In-memory Paddle: every transaction it creates is payable until canceled or paid. */
class FakePaddle implements BillingProvider {
  readonly mode = 'paddle' as const;
  readonly transactions = new Map<string, FakeTransaction>();
  readonly endedSubscriptions = new Map<string, boolean>();
  planChanges: string[] = [];
  /** Resolves only once this many checkouts are being created at the same time. */
  createBarrier = 0;
  afterCreate: ((transactionId: string) => Promise<void>) | null = null;
  onCancel: ((transactionId: string) => void) | null = null;
  failCreate: Error | null = null;
  failState: Error | null = null;
  failSubscription: Error | null = null;
  private waiting: (() => void)[] = [];

  reset(): void {
    this.transactions.clear();
    this.endedSubscriptions.clear();
    this.planChanges = [];
    this.createBarrier = 0;
    this.afterCreate = null;
    this.onCancel = null;
    this.failCreate = null;
    this.failState = null;
    this.failSubscription = null;
    this.waiting = [];
  }

  payable(tenantId: string): string[] {
    return [...this.transactions]
      .filter(([, t]) => t.tenantId === tenantId && t.state === 'open')
      .map(([id]) => id);
  }

  setState(transactionId: string, state: CheckoutState): void {
    const transaction = this.transactions.get(transactionId);
    if (transaction !== undefined) transaction.state = state;
  }

  async checkout(input: CheckoutInput): Promise<CheckoutOutcome> {
    if (this.failCreate !== null) throw this.failCreate;
    if (this.createBarrier > 0) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
        if (this.waiting.length === this.createBarrier) for (const go of this.waiting) go();
      });
    }
    const transactionId = `txn_${randomUUID()}`;
    this.transactions.set(transactionId, {
      tenantId: input.tenantId,
      priceId: input.priceId,
      state: 'open',
      customData: input.customData,
    });
    await this.afterCreate?.(transactionId);
    return { kind: 'overlay', transactionId };
  }

  checkoutState(transactionId: string): Promise<CheckoutState> {
    if (this.failState !== null) return Promise.reject(this.failState);
    return Promise.resolve(this.transactions.get(transactionId)?.state ?? 'gone');
  }

  cancelCheckout(transactionId: string): Promise<void> {
    try {
      this.onCancel?.(transactionId);
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error('cancel failed'));
    }
    if (this.transactions.get(transactionId)?.state !== 'open') return Promise.reject(refused());
    this.setState(transactionId, 'gone');
    return Promise.resolve();
  }

  subscriptionEnded(subscriptionId: string): Promise<boolean> {
    if (this.failSubscription !== null) return Promise.reject(this.failSubscription);
    return Promise.resolve(this.endedSubscriptions.get(subscriptionId) ?? true);
  }

  changePlan(_sub: LinkedSubscription, priceId: string): Promise<void> {
    this.planChanges.push(priceId);
    return Promise.resolve();
  }

  cancelAtPeriodEnd(): Promise<void> {
    return Promise.resolve();
  }

  portalUrl(): Promise<string> {
    return Promise.resolve('https://customer-portal.paddle.com/x');
  }
}

const paddle = new FakePaddle();
const { logger, output } = createCapturingLogger();
const app = buildTestApp({
  logger,
  billing: {
    ...TEST_BILLING_RUNTIME,
    mode: 'paddle',
    paddleProvider: paddle,
    paddleClientConfig: {
      clientToken: 'test_token',
      environment: 'sandbox',
      priceIds: MOCK_PRICE_IDS,
    },
  },
});
const fixtures = new TestFixtures();
type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;

const postCheckout = (owner: Owner, plan: PlanTier) =>
  owner.agent.post('/api/v1/billing/checkout').send({ plan });

async function openCheckout(owner: Owner, plan: PlanTier): Promise<string> {
  const res = await postCheckout(owner, plan);
  expect(res.status).toBe(200);
  const body = CheckoutResponseSchema.parse(res.body);
  if (body.kind !== 'checkout') throw new Error('expected a checkout');
  return body.transactionId;
}

async function expectRefused(owner: Owner, plan: PlanTier, status: 409 | 503): Promise<string> {
  const before = paddle.transactions.size;
  const res = await postCheckout(owner, plan);
  expect(res.status).toBe(status);
  const { error } = ErrorResponseSchema.parse(res.body);
  expect(error.code).toBe(status === 409 ? 'CONFLICT' : 'SERVICE_UNAVAILABLE');
  expect(paddle.transactions.size).toBe(before); // nothing new to pay
  return error.message;
}

const rowOf = (tenantId: string) =>
  withTenantContext(tenantId, (tx) => tx.subscription.findUniqueOrThrow({ where: { tenantId } }));

const setRow = (
  tenantId: string,
  data: {
    status?: SubscriptionStatus;
    plan?: PlanTier;
    paddleSubscriptionId?: string;
    paddleCustomerId?: string;
    paddlePriceId?: string;
    trialEndsAt?: null;
    pendingCheckoutAt?: Date;
  },
) => withTenantContext(tenantId, (tx) => tx.subscription.update({ where: { tenantId }, data }));

interface EventInput {
  type?: string;
  status?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'paused';
  subscriptionId: string;
  customData: PaddleTenantLink;
  plan?: PlanTier;
  occurredAt?: Date;
}

async function deliver(input: EventInput) {
  const type = input.type ?? 'subscription.activated';
  const customer = `ctm_${input.customData.tenantId}`;
  const raw = JSON.stringify({
    event_id: `evt_${randomUUID()}`,
    event_type: type,
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
    data:
      type === 'transaction.completed'
        ? {
            id: `txn_${randomUUID()}`,
            subscription_id: input.subscriptionId,
            customer_id: customer,
            custom_data: input.customData,
          }
        : {
            id: input.subscriptionId,
            status: input.status ?? 'active',
            customer_id: customer,
            items: [{ price: { id: MOCK_PRICE_IDS[input.plan ?? 'PRO'] } }],
            current_billing_period: null,
            scheduled_change: null,
            custom_data: input.customData,
          },
  });
  return request(app)
    .post('/api/v1/webhooks/paddle')
    .set('content-type', 'application/json')
    .set('paddle-signature', signPaddlePayload(raw, TEST_PADDLE_WEBHOOK_SECRET, Date.now() / 1000))
    .send(raw);
}

/** The signed link Paddle copies from the transaction to the subscription. */
function linkOf(transactionId: string): PaddleTenantLink {
  const transaction = paddle.transactions.get(transactionId);
  if (transaction === undefined) throw new Error('unknown transaction');
  return transaction.customData;
}

const alerts = (name: string, tenantId: string) =>
  output()
    .split('\n')
    .filter((line) => line.includes(`"alert":"${name}"`) && line.includes(tenantId));

beforeEach(() => {
  paddle.reset();
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('one payable checkout per workspace', () => {
  it('a second click or tab gets the same transaction', async () => {
    const owner = await fixtures.registerOwner(app, 'co-same');
    const first = await openCheckout(owner, 'PRO');
    expect(await openCheckout(owner, 'PRO')).toBe(first);
    expect(paddle.transactions.size).toBe(1);
    const row = await rowOf(owner.me.tenant.id);
    expect(row).toMatchObject({
      pendingCheckoutTransactionId: first,
      pendingCheckoutPriceId: MOCK_PRICE_IDS.PRO,
    });
    expect(row.pendingCheckoutAt).toBeInstanceOf(Date);
  });

  it('five parallel requests for one plan end with one transaction', async () => {
    const owner = await fixtures.registerOwner(app, 'co-race-same');
    paddle.createBarrier = 5;
    const ids = await Promise.all(Array.from({ length: 5 }, () => openCheckout(owner, 'PRO')));
    expect(new Set(ids).size).toBe(1);
    expect(paddle.transactions.size).toBe(5);
    expect(paddle.payable(owner.me.tenant.id)).toEqual([ids[0]]);
  });

  it('parallel requests for two plans leave one payable transaction', async () => {
    const owner = await fixtures.registerOwner(app, 'co-race-plans');
    paddle.createBarrier = 2;
    const results = await Promise.all([
      postCheckout(owner, 'PRO'),
      postCheckout(owner, 'BUSINESS_VIP'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const row = await rowOf(owner.me.tenant.id);
    expect(paddle.payable(owner.me.tenant.id)).toEqual([row.pendingCheckoutTransactionId]);
  });

  it('workspaces do not share a checkout', async () => {
    const a = await fixtures.registerOwner(app, 'co-tenant-a');
    const b = await fixtures.registerOwner(app, 'co-tenant-b');
    expect(await openCheckout(a, 'PRO')).not.toBe(await openCheckout(b, 'PRO'));
  });

  it('another plan cancels the open checkout first', async () => {
    const owner = await fixtures.registerOwner(app, 'co-switch');
    const pro = await openCheckout(owner, 'PRO');
    const vip = await openCheckout(owner, 'BUSINESS_VIP');
    expect(vip).not.toBe(pro);
    expect(paddle.payable(owner.me.tenant.id)).toEqual([vip]);
    expect((await rowOf(owner.me.tenant.id)).pendingCheckoutPriceId).toBe(
      MOCK_PRICE_IDS.BUSINESS_VIP,
    );
  });

  it('a canceled or unknown checkout is replaced', async () => {
    const owner = await fixtures.registerOwner(app, 'co-gone');
    const first = await openCheckout(owner, 'PRO');
    paddle.setState(first, 'gone');
    const second = await openCheckout(owner, 'PRO');
    expect(second).not.toBe(first);
    paddle.transactions.delete(second);
    expect(await openCheckout(owner, 'PRO')).not.toBe(second);
  });
});

describe('fails closed instead of selling twice', () => {
  it('a paid checkout answers 409; the alert comes only after 15 minutes', async () => {
    const owner = await fixtures.registerOwner(app, 'co-paid');
    const tenantId = owner.me.tenant.id;
    paddle.setState(await openCheckout(owner, 'PRO'), 'paid');
    expect(await expectRefused(owner, 'PRO', 409)).toContain('already being processed');
    await expectRefused(owner, 'STARTER', 409);
    expect(alerts('billing_payment_unapplied', tenantId)).toHaveLength(0);

    await setRow(tenantId, { pendingCheckoutAt: new Date(Date.now() - 16 * 60_000) });
    await expectRefused(owner, 'PRO', 409);
    expect(alerts('billing_payment_unapplied', tenantId)).toHaveLength(1);
  });

  it('paid while its cancel was on the way: 409', async () => {
    const owner = await fixtures.registerOwner(app, 'co-cancel-paid');
    const pro = await openCheckout(owner, 'PRO');
    paddle.onCancel = (id) => {
      paddle.setState(id, 'paid');
    };
    await expectRefused(owner, 'BUSINESS_VIP', 409);
    expect((await rowOf(owner.me.tenant.id)).pendingCheckoutTransactionId).toBe(pro);
  });

  it('a cancel that is not confirmed is read again: open is 503, canceled goes on', async () => {
    const owner = await fixtures.registerOwner(app, 'co-cancel-unclear');
    const pro = await openCheckout(owner, 'PRO');
    paddle.onCancel = () => {
      throw timeout();
    };
    await expectRefused(owner, 'BUSINESS_VIP', 503);
    // The answer was lost, but Paddle did cancel it.
    paddle.onCancel = (id) => {
      paddle.setState(id, 'gone');
      throw timeout();
    };
    expect(await openCheckout(owner, 'BUSINESS_VIP')).not.toBe(pro);
    expect(paddle.payable(owner.me.tenant.id)).toHaveLength(1);
  });

  it('a Paddle timeout answers 503 and stores or creates nothing', async () => {
    const owner = await fixtures.registerOwner(app, 'co-timeout');
    paddle.failCreate = timeout();
    await expectRefused(owner, 'PRO', 503);
    expect((await rowOf(owner.me.tenant.id)).pendingCheckoutTransactionId).toBeNull();
    paddle.failCreate = null;
    const id = await openCheckout(owner, 'PRO');
    paddle.failState = timeout();
    await expectRefused(owner, 'PRO', 503);
    paddle.failState = null;
    expect(await openCheckout(owner, 'PRO')).toBe(id);
  });

  it('a paused subscription (stored as CANCELED) blocks a second one', async () => {
    const owner = await fixtures.registerOwner(app, 'co-paused');
    await setRow(owner.me.tenant.id, {
      status: 'CANCELED',
      paddleSubscriptionId: 'sub_paused',
      paddleCustomerId: 'ctm_paused',
      paddlePriceId: MOCK_PRICE_IDS.PRO,
      trialEndsAt: null,
    });
    paddle.endedSubscriptions.set('sub_paused', false);
    expect(await expectRefused(owner, 'PRO', 409)).toContain('support');
    paddle.failSubscription = timeout();
    await expectRefused(owner, 'PRO', 503);
    paddle.failSubscription = null;
    paddle.endedSubscriptions.set('sub_paused', true);
    await openCheckout(owner, 'PRO');
  });

  it('PAST_DUE is changed in place', async () => {
    const owner = await fixtures.registerOwner(app, 'co-past-due');
    await setRow(owner.me.tenant.id, {
      status: 'PAST_DUE',
      plan: 'STARTER',
      paddleSubscriptionId: `sub_${randomUUID()}`,
      paddleCustomerId: 'ctm_due',
      paddlePriceId: MOCK_PRICE_IDS.STARTER,
      trialEndsAt: null,
    });
    const res = await postCheckout(owner, 'PRO');
    expect(CheckoutResponseSchema.parse(res.body).kind).toBe('updated');
    expect(paddle.planChanges).toEqual([MOCK_PRICE_IDS.PRO]);
    expect(paddle.transactions.size).toBe(0);
  });
});

describe('webhook during a checkout (compare-and-set under the row lock)', () => {
  it.each([
    ['PRO', 200],
    ['BUSINESS_VIP', 409],
  ] as const)(
    'subscription activated on PRO while %s is created: %i, unused transaction canceled',
    async (plan, status) => {
      const owner = await fixtures.registerOwner(app, `co-cas-${plan.toLowerCase()}`);
      const tenantId = owner.me.tenant.id;
      const subscriptionId = `sub_${randomUUID()}`;
      paddle.afterCreate = async (id) => {
        expect((await deliver({ subscriptionId, customData: linkOf(id) })).status).toBe(200);
      };
      const res = await postCheckout(owner, plan);
      expect(res.status).toBe(status);
      if (status === 200) expect(CheckoutResponseSchema.parse(res.body).kind).toBe('updated');
      expect(paddle.payable(tenantId)).toEqual([]);
      expect(await rowOf(tenantId)).toMatchObject({
        status: 'ACTIVE',
        paddleSubscriptionId: subscriptionId,
        pendingCheckoutTransactionId: null,
      });
    },
  );

  it('a status change alone (same pending id and subscription) is also refused', async () => {
    const owner = await fixtures.registerOwner(app, 'co-cas-status');
    const tenantId = owner.me.tenant.id;
    paddle.afterCreate = async () => {
      await setRow(tenantId, { status: 'EXPIRED' });
    };
    expect((await postCheckout(owner, 'PRO')).status).toBe(409);
    expect(paddle.payable(tenantId)).toEqual([]);
    expect((await rowOf(tenantId)).pendingCheckoutTransactionId).toBeNull();
  });

  it('still answers when the unused transaction cannot be canceled', async () => {
    const owner = await fixtures.registerOwner(app, 'co-cas-discard');
    paddle.onCancel = () => {
      throw timeout();
    };
    paddle.afterCreate = async (id) => {
      await deliver({ subscriptionId: `sub_${randomUUID()}`, customData: linkOf(id) });
    };
    expect((await postCheckout(owner, 'PRO')).status).toBe(200);
    expect(output()).toContain('unused paddle transaction could not be canceled');
  });
});

describe('after the payment', () => {
  it('activation clears the pending checkout; a later cancellation allows a new one', async () => {
    const owner = await fixtures.registerOwner(app, 'co-activate');
    const tenantId = owner.me.tenant.id;
    const id = await openCheckout(owner, 'PRO');
    paddle.setState(id, 'paid');
    const subscriptionId = `sub_${randomUUID()}`;
    const customData = linkOf(id);

    // The transaction event alone does not say that the subscription is live.
    await deliver({ type: 'transaction.completed', subscriptionId, customData });
    expect((await rowOf(tenantId)).pendingCheckoutTransactionId).toBe(id);
    await deliver({ subscriptionId, customData });
    expect(await rowOf(tenantId)).toMatchObject({
      status: 'ACTIVE',
      pendingCheckoutTransactionId: null,
      pendingCheckoutPriceId: null,
      pendingCheckoutAt: null,
    });

    await deliver({
      type: 'subscription.canceled',
      status: 'canceled',
      subscriptionId,
      customData,
    });
    expect(await openCheckout(owner, 'PRO')).not.toBe(id);
  });
});

describe('alert: duplicate_subscription', () => {
  /** Workspace with a live subscription, and the signed link for further events. */
  async function liveWorkspace(label: string) {
    const owner = await fixtures.registerOwner(app, label);
    const customData = linkOf(await openCheckout(owner, 'PRO'));
    const subscriptionId = `sub_live_${randomUUID()}`;
    await deliver({ subscriptionId, customData });
    return { tenantId: owner.me.tenant.id, customData, subscriptionId };
  }

  it.each(['active', 'trialing', 'past_due'] as const)(
    'fires for a second subscription that is %s, even with an older timestamp',
    async (status) => {
      const { tenantId, customData, subscriptionId } = await liveWorkspace(`dup-${status}`);
      const before = await rowOf(tenantId);
      const second = `sub_second_${randomUUID()}`;
      await deliver({
        type: 'subscription.updated',
        status,
        subscriptionId: second,
        customData,
        occurredAt: new Date(Date.now() - 3_600_000),
      });
      const [line, ...rest] = alerts('duplicate_subscription', tenantId);
      expect(rest).toEqual([]);
      expect(line).toContain(second);
      expect(line).toContain(subscriptionId);
      expect(await rowOf(tenantId)).toEqual(before);
    },
  );

  it('protects a linked subscription that is still in its Paddle trial', async () => {
    const owner = await fixtures.registerOwner(app, 'dup-trial-row');
    const tenantId = owner.me.tenant.id;
    const customData = linkOf(await openCheckout(owner, 'PRO'));
    const subscriptionId = `sub_trial_${randomUUID()}`;
    await deliver({ status: 'trialing', subscriptionId, customData });
    await deliver({ subscriptionId: `sub_second_${randomUUID()}`, customData });
    expect(alerts('duplicate_subscription', tenantId)).toHaveLength(1);
    expect((await rowOf(tenantId)).paddleSubscriptionId).toBe(subscriptionId);
  });

  it.each([
    ['subscription.canceled', 'canceled'],
    ['subscription.updated', 'canceled'],
    ['subscription.paused', 'paused'],
    ['transaction.completed', undefined],
  ] as const)('stays silent for a late %s (%s) of an older one', async (type, status) => {
    const { tenantId, customData } = await liveWorkspace('dup-silent');
    const before = await rowOf(tenantId);
    for (const occurredAt of [new Date(Date.now() - 3_600_000), new Date(Date.now() + 1_000)]) {
      const res = await deliver({
        type,
        ...(status !== undefined && { status }),
        subscriptionId: `sub_old_${randomUUID()}`,
        customData,
        occurredAt,
      });
      expect(res.status).toBe(200);
    }
    expect(alerts('duplicate_subscription', tenantId)).toEqual([]);
    expect(await rowOf(tenantId)).toEqual(before);
  });
});

describe('migration 0015 constraints', () => {
  it('rejects a half-filled pending checkout and a transaction shared by two workspaces', async () => {
    const a = await fixtures.registerOwner(app, 'co-db-a');
    const b = await fixtures.registerOwner(app, 'co-db-b');
    await expect(
      withTenantContext(a.me.tenant.id, (tx) =>
        tx.subscription.update({
          where: { tenantId: a.me.tenant.id },
          data: { pendingCheckoutTransactionId: 'txn_half' },
        }),
      ),
    ).rejects.toThrow(/chk_subscriptions_pending_checkout/);
    const id = await openCheckout(a, 'PRO');
    await expect(
      withTenantContext(b.me.tenant.id, (tx) =>
        tx.subscription.update({
          where: { tenantId: b.me.tenant.id },
          data: {
            pendingCheckoutTransactionId: id,
            pendingCheckoutPriceId: 'pri',
            pendingCheckoutAt: new Date(),
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});
