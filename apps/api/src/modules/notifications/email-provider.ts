import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RuntimeEnv } from '../../config/env';
import type { Logger } from '../../lib/logger';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /**
   * Resend `Idempotency-Key` (≤256 chars, 24h window). Must be unique PER REQUEST:
   * per-recipient sends need a per-recipient key, or Resend replays the first one.
   */
  idempotencyKey?: string;
}

export interface EmailSendResult {
  /** Provider message id (Resend id, or a generated id for the mock). */
  id: string;
}

/**
 * Pluggable transactional email. Always called strictly OUTSIDE any DB
 * transaction. Implementations never log recipients, subjects or bodies.
 */
export interface EmailProvider {
  readonly mode: 'resend' | 'mock';
  send(message: EmailMessage, signal?: AbortSignal): Promise<EmailSendResult>;
}

export type EmailErrorCode = 'TIMEOUT' | 'NETWORK_ERROR' | 'REJECTED' | 'UPSTREAM_ERROR';

/** Typed delivery failure; `message` never contains the recipient or content. */
export class EmailDeliveryError extends Error {
  readonly code: EmailErrorCode;
  readonly status: number | null;

  constructor(code: EmailErrorCode, status: number | null = null, options?: ErrorOptions) {
    super(`Email delivery failed (${code}${status === null ? '' : ` ${String(status)}`})`, options);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.status = status;
  }
}

export interface EmailFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type EmailFetchFn = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<EmailFetchResponse>;

export const RESEND_API_URL = 'https://api.resend.com/emails';
export const EMAIL_TIMEOUT_MS = 10_000;

const ResendResponseSchema = z.object({ id: z.string().min(1) });

export interface ResendEmailProviderOptions {
  apiKey: string;
  from: string;
  logger: Logger;
  fetchFn?: EmailFetchFn;
  timeoutMs?: number;
}

export class ResendEmailProvider implements EmailProvider {
  readonly mode = 'resend' as const;
  private readonly fetchFn: EmailFetchFn;
  private readonly timeoutMs: number;

  constructor(private readonly options: ResendEmailProviderOptions) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? EMAIL_TIMEOUT_MS;
  }

  async send(message: EmailMessage, signal?: AbortSignal): Promise<EmailSendResult> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    let res: EmailFetchResponse;
    try {
      res = await this.fetchFn(RESEND_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          ...(message.idempotencyKey !== undefined && {
            'Idempotency-Key': message.idempotencyKey,
          }),
        },
        body: JSON.stringify({
          from: this.options.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html !== undefined && { html: message.html }),
        }),
        signal: combined,
      });
    } catch (err: unknown) {
      const timedOut = timeout.aborted;
      this.options.logger.warn(
        { provider: 'resend', code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR' },
        'email send failed',
      );
      throw new EmailDeliveryError(timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', null, { cause: err });
    }
    if (!res.ok) {
      const code: EmailErrorCode =
        res.status >= 400 && res.status < 500 && res.status !== 429 ? 'REJECTED' : 'UPSTREAM_ERROR';
      this.options.logger.warn({ provider: 'resend', status: res.status, code }, 'email rejected');
      throw new EmailDeliveryError(code, res.status);
    }
    const parsed = ResendResponseSchema.safeParse(await res.json());
    if (!parsed.success) throw new EmailDeliveryError('UPSTREAM_ERROR', res.status);
    this.options.logger.info({ provider: 'resend', emailId: parsed.data.id }, 'email sent');
    return { id: parsed.data.id };
  }
}

export interface CapturedEmail extends EmailMessage {
  id: string;
}

/**
 * Deterministic sink for dev / tests: keeps deliveries in memory (bounded)
 * and logs only the generated id — never the recipient or content.
 */
export class MockEmailProvider implements EmailProvider {
  readonly mode = 'mock' as const;
  readonly deliveries: CapturedEmail[] = [];
  private failuresLeft = 0;
  /** Mirrors Resend: a repeated idempotency key replays the first result. */
  private readonly idempotent = new Map<string, string>();

  constructor(
    private readonly logger?: Logger,
    private readonly maxCaptured = 200,
  ) {}

  /** Test hook: the next `count` sends reject with `UPSTREAM_ERROR`. */
  failNext(count = 1): void {
    this.failuresLeft = count;
  }

  send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      return Promise.reject(new EmailDeliveryError('UPSTREAM_ERROR', 503));
    }
    if (message.idempotencyKey !== undefined) {
      const replayed = this.idempotent.get(message.idempotencyKey);
      if (replayed !== undefined) return Promise.resolve({ id: replayed });
    }
    const id = `mock-${randomUUID()}`;
    if (message.idempotencyKey !== undefined) this.idempotent.set(message.idempotencyKey, id);
    this.deliveries.push({ ...message, id });
    if (this.deliveries.length > this.maxCaptured) this.deliveries.shift();
    this.logger?.info({ provider: 'mock', emailId: id }, 'email captured (mock provider)');
    return Promise.resolve({ id });
  }
}

/**
 * EMAIL_PROVIDER=mock → mock; EMAIL_PROVIDER=resend → Resend (key required,
 * enforced by the env schema); unset → Resend when RESEND_API_KEY is set.
 */
export function createEmailProvider(env: RuntimeEnv, logger: Logger): EmailProvider {
  const wantsResend =
    env.EMAIL_PROVIDER === 'resend' ||
    (env.EMAIL_PROVIDER === undefined && env.RESEND_API_KEY !== undefined);
  if (wantsResend) {
    if (env.RESEND_API_KEY === undefined) {
      throw new Error('EMAIL_PROVIDER=resend requires RESEND_API_KEY');
    }
    logger.info({ provider: 'resend' }, 'email provider selected');
    return new ResendEmailProvider({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, logger });
  }
  logger.info({ provider: 'mock' }, 'email provider selected (mock, no RESEND_API_KEY)');
  return new MockEmailProvider(logger);
}

/** Contacts on Meta channels get native messages in Phase 4; everyone else gets email. */
/**
 * Where to email a customer notification: email-first contacts always; a
 * WhatsApp / Instagram contact only when the Meta route fell back (channel
 * disconnected, 24h window closed without a template, or send rejected).
 */
export function emailTarget(
  email: string | null,
  channelType: string,
  metaFallback: boolean,
): string | null {
  if (email === null || email === '') return null;
  return metaFallback || prefersEmailDelivery(email, channelType) ? email : null;
}

export function prefersEmailDelivery(email: string | null, channelType: string): email is string {
  return (
    email !== null && email !== '' && channelType !== 'WHATSAPP' && channelType !== 'INSTAGRAM'
  );
}
