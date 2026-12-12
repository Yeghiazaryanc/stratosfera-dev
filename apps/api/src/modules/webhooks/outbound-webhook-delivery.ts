import { createHmac } from 'node:crypto';
import type { OutboundWebhookBody, OutboundWebhookEvent } from '@stratosfera/shared';
import { Agent, type Dispatcher, fetch as undiciFetch } from 'undici';
import {
  type ResolveFn,
  UrlImportError,
  assertSafeUrl,
  createGuardedLookup,
  defaultResolve,
  resolvePublicAddresses,
} from '../knowledge/url-fetcher';

/**
 * SSRF-safe single POST to a tenant's booking webhook (Zapier / Make).
 *
 * Same defense in depth as the URL import: URL rules → pre-flight DNS (every
 * address public) → connect-time guarded lookup (DNS-rebinding safe). Unlike
 * the importer, redirects are NEVER followed. Runs strictly outside any DB
 * transaction; never logs the body, the URL or the secret.
 */

export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_USER_AGENT = 'Stratosfera-Webhooks/1.0';

export type WebhookDeliveryErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_DESTINATION'
  | 'DNS_FAILED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'REDIRECT_NOT_FOLLOWED'
  | 'HTTP_ERROR';

/** Codes that can never succeed on retry (configuration / policy problems). */
const PERMANENT_CODES: ReadonlySet<WebhookDeliveryErrorCode> = new Set([
  'INVALID_URL',
  'BLOCKED_DESTINATION',
  'REDIRECT_NOT_FOLLOWED',
]);

export class WebhookDeliveryError extends Error {
  readonly code: WebhookDeliveryErrorCode;
  readonly statusCode: number | null;
  /** False → retrying cannot help (BullMQ `UnrecoverableError`). */
  readonly retryable: boolean;

  constructor(
    code: WebhookDeliveryErrorCode,
    statusCode: number | null = null,
    options?: ErrorOptions,
  ) {
    super(
      `Webhook delivery failed (${code}${statusCode === null ? '' : ` ${String(statusCode)}`})`,
      options,
    );
    this.name = 'WebhookDeliveryError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = isRetryable(code, statusCode);
  }
}

/** 5xx, 408, 429 and transport failures retry; other 4xx and policy failures do not. */
export function isRetryable(code: WebhookDeliveryErrorCode, statusCode: number | null): boolean {
  if (PERMANENT_CODES.has(code)) return false;
  if (code === 'HTTP_ERROR' && statusCode !== null) {
    return statusCode >= 500 || statusCode === 408 || statusCode === 429;
  }
  return true;
}

/** `sha256=<hex HMAC-SHA256(secret, rawBody)>` over the exact bytes sent. */
export function signWebhookBody(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

export interface WebhookResponseLike {
  status: number;
  /** Releases the (never read) response body. */
  cancel(): Promise<void>;
}

export interface WebhookFetchInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'manual';
  signal: AbortSignal;
  dispatcher: Dispatcher;
}

export type WebhookFetchFn = (url: string, init: WebhookFetchInit) => Promise<WebhookResponseLike>;

const defaultFetch: WebhookFetchFn = async (url, init) => {
  const res = await undiciFetch(url, init);
  const { body } = res;
  return {
    status: res.status,
    cancel: () => (body === null ? Promise.resolve() : body.cancel()),
  };
};

export interface WebhookDeliveryRequest {
  url: string;
  /** Decrypted signing secret, or null when none is configured. */
  secret: string | null;
  event: OutboundWebhookEvent;
  deliveryId: string;
  body: OutboundWebhookBody;
}

export interface WebhookDeliveryResult {
  statusCode: number;
}

export interface WebhookDelivererOptions {
  resolve?: ResolveFn;
  fetchFn?: WebhookFetchFn;
  /** Injectable for tests (e.g. to observe `destroy`). */
  createAgent?: (resolve: ResolveFn, timeoutMs: number) => Agent;
  timeoutMs?: number;
}

export type WebhookDeliverer = (request: WebhookDeliveryRequest) => Promise<WebhookDeliveryResult>;

function defaultAgent(resolve: ResolveFn, timeoutMs: number): Agent {
  return new Agent({
    connect: { lookup: createGuardedLookup(resolve), timeout: timeoutMs },
    connections: 1,
    pipelining: 0,
  });
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

/** A `UrlImportError` raised inside the guarded lookup arrives wrapped by fetch. */
function findPolicyError(err: unknown): UrlImportError | null {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof UrlImportError) return current;
    current = current.cause;
  }
  return null;
}

function mapPolicyError(err: UrlImportError): WebhookDeliveryError {
  switch (err.code) {
    case 'INVALID_URL':
    case 'BLOCKED_DESTINATION':
    case 'DNS_FAILED':
    case 'TIMEOUT':
      return new WebhookDeliveryError(err.code, null, { cause: err });
    default:
      return new WebhookDeliveryError('NETWORK_ERROR', null, { cause: err });
  }
}

/** Releasing an aborted / already-closed body may reject: that is expected here. */
async function releaseBody(res: WebhookResponseLike): Promise<void> {
  try {
    await res.cancel();
  } catch (err: unknown) {
    if (!isAbortError(err) && !(err instanceof TypeError)) throw err;
  }
}

export function createWebhookDeliverer(options: WebhookDelivererOptions = {}): WebhookDeliverer {
  const resolve = options.resolve ?? defaultResolve;
  const fetchFn = options.fetchFn ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const createAgent = options.createAgent ?? defaultAgent;

  return async (request) => {
    let url: URL;
    try {
      url = assertSafeUrl(request.url);
      await resolvePublicAddresses(url.hostname, resolve);
    } catch (err: unknown) {
      if (err instanceof UrlImportError) throw mapPolicyError(err);
      throw err;
    }

    const rawBody = JSON.stringify(request.body);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': WEBHOOK_USER_AGENT,
      'x-stratosfera-event': request.event,
      'x-stratosfera-delivery-id': request.deliveryId,
      ...(request.secret !== null && {
        'x-stratosfera-signature': signWebhookBody(request.secret, rawBody),
      }),
    };

    const agent = createAgent(resolve, timeoutMs);
    const signal = AbortSignal.timeout(timeoutMs);
    let res: WebhookResponseLike | null = null;
    try {
      res = await fetchFn(url.toString(), {
        method: 'POST',
        headers,
        body: rawBody,
        redirect: 'manual',
        signal,
        dispatcher: agent,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new WebhookDeliveryError('REDIRECT_NOT_FOLLOWED', res.status);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new WebhookDeliveryError('HTTP_ERROR', res.status);
      }
      return { statusCode: res.status };
    } catch (err: unknown) {
      if (err instanceof WebhookDeliveryError) throw err;
      const policy = findPolicyError(err);
      if (policy !== null) throw mapPolicyError(policy);
      if (signal.aborted || isAbortError(err)) {
        throw new WebhookDeliveryError('TIMEOUT', null, { cause: err });
      }
      throw new WebhookDeliveryError('NETWORK_ERROR', null, { cause: err });
    } finally {
      // The response body is never read: release it, THEN tear the agent down.
      if (res !== null) await releaseBody(res);
      await agent.destroy();
    }
  };
}
