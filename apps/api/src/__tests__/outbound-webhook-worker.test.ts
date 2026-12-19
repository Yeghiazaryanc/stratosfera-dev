import { createHmac, randomUUID } from 'node:crypto';
import type { BookingDto } from '@stratosfera/shared';
import { Agent } from 'undici';
import { describe, expect, it } from 'vitest';
import type { ResolveFn } from '../modules/knowledge/url-fetcher';
import {
  type WebhookDeliverer,
  WebhookDeliveryError,
  type WebhookFetchFn,
  type WebhookFetchInit,
  createWebhookDeliverer,
  isRetryable,
  signWebhookBody,
} from '../modules/webhooks/outbound-webhook-delivery';
import {
  buildBookingWebhookBody,
  outboundWebhookJobId,
} from '../modules/webhooks/outbound-webhook-queue';

const PUBLIC_IP = '93.184.216.34';
const SECRET = 'whsec_test_0123456789abcdef';

const BOOKING: BookingDto = {
  id: '00000000-0000-4000-8000-000000000002',
  status: 'CONFIRMED',
  bookingMode: 'HOURLY',
  serviceId: '00000000-0000-4000-8000-000000000001',
  serviceName: 'Ceramic coating',
  resourceId: '00000000-0000-4000-8000-000000000003',
  resourceName: 'Bay 1',
  resourceKind: 'SPECIALIST',
  contactId: '00000000-0000-4000-8000-000000000004',
  customerName: 'Aram',
  customerPhone: '+37491000000',
  customerEmail: 'aram@example.com',
  conversationId: null,
  startAt: '2027-01-10T06:00:00.000Z',
  endAt: '2027-01-10T14:00:00.000Z',
  partySize: null,
  adultsCount: null,
  childrenCount: null,
  quantity: 1,
  comboGroupId: null,
  comboPosition: null,
  estimatedValueMinor: 180_000,
  currency: 'AMD',
  isAfterHoursBooking: false,
  bookedBy: 'AI',
  calendarSyncStatus: 'NOT_CONNECTED',
  notes: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};

interface Harness {
  events: string[];
  requests: { url: string; init: WebhookFetchInit }[];
  agents: Agent[];
  deliver: WebhookDeliverer;
}

/**
 * Real SSRF checks + real undici Agents; the network is faked. Events record
 * whether the agent was already destroyed when the body was released, and
 * `settle()` records the final agent state, proving cancel → destroy order.
 */
function harness(
  respond: (url: string, signal: AbortSignal) => Promise<number> | number,
  dns: Readonly<Record<string, string>> = {},
  timeoutMs?: number,
): Harness {
  const events: string[] = [];
  const requests: { url: string; init: WebhookFetchInit }[] = [];
  const agents: Agent[] = [];
  const resolve: ResolveFn = (hostname) =>
    Promise.resolve([{ address: dns[hostname] ?? PUBLIC_IP, family: 4 }]);
  const fetchFn: WebhookFetchFn = async (url, init) => {
    requests.push({ url, init });
    const status = await respond(url, init.signal);
    return {
      status,
      cancel: () => {
        events.push(
          agents.at(-1)?.destroyed === true ? 'body.cancel(after destroy)' : 'body.cancel',
        );
        return Promise.resolve();
      },
    };
  };
  const deliver = createWebhookDeliverer({
    resolve,
    fetchFn,
    ...(timeoutMs !== undefined && { timeoutMs }),
    createAgent: () => {
      const agent = new Agent();
      agents.push(agent);
      return agent;
    },
  });
  return {
    events,
    requests,
    agents,
    deliver: async (req) => {
      try {
        return await deliver(req);
      } finally {
        if (agents.length > 0) {
          events.push(agents.every((a) => a.destroyed) ? 'agent.destroyed' : 'agent.open');
        }
      }
    },
  };
}

function request(url: string, secret: string | null = SECRET) {
  const deliveryId = randomUUID();
  return {
    url,
    secret,
    event: 'booking.created' as const,
    deliveryId,
    body: buildBookingWebhookBody(
      'booking.created',
      deliveryId,
      new Date('2027-01-01T00:00:00Z'),
      BOOKING,
    ),
  };
}

describe('outbound webhook payload', () => {
  it('is a flat Zapier / Make friendly snapshot', () => {
    const deliveryId = randomUUID();
    const body = buildBookingWebhookBody(
      'booking.created',
      deliveryId,
      new Date('2027-01-01T00:00:00Z'),
      BOOKING,
    );
    expect(body).toEqual({
      event: 'booking.created',
      deliveryId,
      timestamp: '2027-01-01T00:00:00.000Z',
      booking: {
        id: BOOKING.id,
        status: 'CONFIRMED',
        bookingMode: 'HOURLY',
        serviceName: 'Ceramic coating',
        resourceName: 'Bay 1',
        startAt: BOOKING.startAt,
        endAt: BOOKING.endAt,
        customerName: 'Aram',
        customerPhone: '+37491000000',
        customerEmail: 'aram@example.com',
        estimatedValueMinor: 180_000,
        currency: 'AMD',
        notes: null,
      },
    });
    expect(outboundWebhookJobId(deliveryId)).toBe(`wh-${deliveryId}`);
    expect(outboundWebhookJobId(deliveryId)).not.toContain(':');
  });
});

describe('createWebhookDeliverer', () => {
  it('signs the exact raw body with HMAC-SHA256 and sends the event headers', async () => {
    const h = harness(() => 200);
    const req = request('https://hooks.zapier.com/hooks/catch/1/abc');
    await expect(h.deliver(req)).resolves.toEqual({ statusCode: 200 });

    const sent = h.requests[0];
    expect(sent?.init.redirect).toBe('manual');
    expect(sent?.init.method).toBe('POST');
    const raw = sent?.init.body ?? '';
    expect(JSON.parse(raw)).toEqual(req.body);
    const expected = `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
    expect(sent?.init.headers).toMatchObject({
      'content-type': 'application/json',
      'x-stratosfera-event': 'booking.created',
      'x-stratosfera-delivery-id': req.deliveryId,
      'x-stratosfera-signature': expected,
    });
    expect(signWebhookBody(SECRET, raw)).toBe(expected);
    // Body released first, then the agent destroyed.
    expect(h.events).toEqual(['body.cancel', 'agent.destroyed']);
  });

  it('omits the signature header when no secret is configured', async () => {
    const h = harness(() => 204);
    await h.deliver(request('https://hook.eu1.make.com/xyz', null));
    expect(h.requests[0]?.init.headers).not.toHaveProperty('x-stratosfera-signature');
  });

  it.each([
    'http://127.0.0.1/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost/hook',
    'http://[::1]/hook',
    'https://user:pass@hooks.example.com/x',
    'https://hooks.example.com:6379/x',
    'ftp://hooks.example.com/x',
  ])('rejects %s before any socket is opened', async (url) => {
    const h = harness(() => 200);
    const err = await h.deliver(request(url)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WebhookDeliveryError);
    expect((err as WebhookDeliveryError).retryable).toBe(false);
    expect(h.requests).toHaveLength(0);
    expect(h.agents).toHaveLength(0);
  });

  it('rejects public hostnames that resolve to private / metadata addresses', async () => {
    for (const address of ['127.0.0.1', '169.254.169.254', '10.0.0.5']) {
      const h = harness(() => 200, { 'evil.example.com': address });
      await expect(h.deliver(request('https://evil.example.com/hook'))).rejects.toMatchObject({
        code: 'BLOCKED_DESTINATION',
        retryable: false,
      });
      expect(h.requests).toHaveLength(0);
    }
  });

  it('never follows redirects and still releases the body before destroying the agent', async () => {
    const h = harness(() => 302);
    await expect(h.deliver(request('https://hooks.example.com/hook'))).rejects.toMatchObject({
      code: 'REDIRECT_NOT_FOLLOWED',
      statusCode: 302,
      retryable: false,
    });
    expect(h.requests).toHaveLength(1);
    expect(h.events).toEqual(['body.cancel', 'agent.destroyed']);
  });

  it('classifies HTTP failures: 5xx / 408 / 429 retry, other 4xx do not', async () => {
    for (const [status, retryable] of [
      [500, true],
      [503, true],
      [408, true],
      [429, true],
      [400, false],
      [404, false],
    ] as const) {
      const h = harness(() => status);
      await expect(h.deliver(request('https://hooks.example.com/hook'))).rejects.toMatchObject({
        code: 'HTTP_ERROR',
        statusCode: status,
        retryable,
      });
      expect(h.events).toEqual(['body.cancel', 'agent.destroyed']);
    }
    expect(isRetryable('NETWORK_ERROR', null)).toBe(true);
    expect(isRetryable('BLOCKED_DESTINATION', null)).toBe(false);
  });

  it('times out a hung endpoint and destroys the agent', async () => {
    const h = harness(
      (_url, signal) =>
        new Promise<number>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
          });
        }),
      {},
      25,
    );
    await expect(h.deliver(request('https://slow.example.com/hook'))).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });
    expect(h.events).toEqual(['agent.destroyed']);
  });
});
