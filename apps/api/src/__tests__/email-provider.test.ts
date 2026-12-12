import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import {
  EmailDeliveryError,
  type EmailFetchFn,
  MockEmailProvider,
  RESEND_API_URL,
  ResendEmailProvider,
  createEmailProvider,
  prefersEmailDelivery,
} from '../modules/notifications/email-provider';
import { reminderEmail, waitlistManagerEmail } from '../modules/notifications/email-messages';
import { loadWorkerEnv } from '../config/env';

const RECIPIENT = 'customer-secret@example.com';
const SUBJECT = 'Reminder: your visit';
const BODY = 'Private appointment details';

/** Captures every log line so tests can assert that no PII leaks. */
function capturingLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
  return { logger: createLogger({ level: 'debug', destination }), lines };
}

function okResponse(json: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(json) };
}

describe('ResendEmailProvider', () => {
  it('POSTs the Resend payload with bearer auth and returns the provider id', async () => {
    const { logger, lines } = capturingLogger();
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchFn: EmailFetchFn = (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(okResponse({ id: 're_123' }));
    };
    const provider = new ResendEmailProvider({
      apiKey: 'rk_test_key',
      from: 'Stratosfera <noreply@stratosfera.io>',
      logger,
      fetchFn,
    });

    const result = await provider.send({ to: RECIPIENT, subject: SUBJECT, text: BODY });

    expect(result).toEqual({ id: 're_123' });
    expect(provider.mode).toBe('resend');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RESEND_API_URL);
    expect(calls[0]?.headers.Authorization).toBe('Bearer rk_test_key');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      from: 'Stratosfera <noreply@stratosfera.io>',
      to: [RECIPIENT],
      subject: SUBJECT,
      text: BODY,
    });
    const logged = lines.join('\n');
    expect(logged).toContain('re_123');
    for (const secret of [RECIPIENT, SUBJECT, BODY, 'rk_test_key']) {
      expect(logged).not.toContain(secret);
    }
  });

  it('maps 4xx to REJECTED and 5xx / 429 to UPSTREAM_ERROR without logging PII', async () => {
    const { logger, lines } = capturingLogger();
    for (const [status, code] of [
      [422, 'REJECTED'],
      [429, 'UPSTREAM_ERROR'],
      [503, 'UPSTREAM_ERROR'],
    ] as const) {
      const provider = new ResendEmailProvider({
        apiKey: 'k',
        from: 'x@y.z',
        logger,
        fetchFn: () => Promise.resolve(okResponse({ message: 'nope' }, status)),
      });
      const err = await provider
        .send({ to: RECIPIENT, subject: SUBJECT, text: BODY })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect(err).toMatchObject({ code, status });
    }
    expect(lines.join('\n')).not.toContain(RECIPIENT);
  });

  it('times out hung requests with a TIMEOUT error', async () => {
    const { logger } = capturingLogger();
    const fetchFn: EmailFetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted'));
        });
      });
    const provider = new ResendEmailProvider({
      apiKey: 'k',
      from: 'x@y.z',
      logger,
      fetchFn,
      timeoutMs: 20,
    });
    await expect(
      provider.send({ to: RECIPIENT, subject: SUBJECT, text: BODY }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('maps transport failures to NETWORK_ERROR and malformed responses to UPSTREAM_ERROR', async () => {
    const { logger } = capturingLogger();
    const broken = new ResendEmailProvider({
      apiKey: 'k',
      from: 'x@y.z',
      logger,
      fetchFn: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(
      broken.send({ to: RECIPIENT, subject: SUBJECT, text: BODY }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    const weird = new ResendEmailProvider({
      apiKey: 'k',
      from: 'x@y.z',
      logger,
      fetchFn: () => Promise.resolve(okResponse({ unexpected: true })),
    });
    await expect(weird.send({ to: RECIPIENT, subject: SUBJECT, text: BODY })).rejects.toMatchObject(
      {
        code: 'UPSTREAM_ERROR',
      },
    );
  });

  it('honours a caller abort signal', async () => {
    const { logger } = capturingLogger();
    const controller = new AbortController();
    const provider = new ResendEmailProvider({
      apiKey: 'k',
      from: 'x@y.z',
      logger,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new Error('aborted by caller'));
          });
        }),
    });
    const pending = provider.send(
      { to: RECIPIENT, subject: SUBJECT, text: BODY },
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('MockEmailProvider + factory', () => {
  it('captures deliveries in memory and can simulate failures', async () => {
    const mock = new MockEmailProvider();
    await mock.send({ to: RECIPIENT, subject: SUBJECT, text: BODY });
    expect(mock.deliveries).toEqual([
      expect.objectContaining({ to: RECIPIENT, subject: SUBJECT, text: BODY }),
    ]);
    mock.failNext();
    await expect(mock.send({ to: RECIPIENT, subject: SUBJECT, text: BODY })).rejects.toBeInstanceOf(
      EmailDeliveryError,
    );
    expect(mock.deliveries).toHaveLength(1);
  });

  it('selects Resend only with an API key', () => {
    const logger = createLogger({ level: 'silent' });
    const base = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
    };
    expect(createEmailProvider(loadWorkerEnv(base), logger).mode).toBe('mock');
    expect(
      createEmailProvider(loadWorkerEnv({ ...base, RESEND_API_KEY: 're_key' }), logger).mode,
    ).toBe('resend');
    expect(
      createEmailProvider(
        loadWorkerEnv({ ...base, RESEND_API_KEY: 're_key', EMAIL_PROVIDER: 'mock' }),
        logger,
      ).mode,
    ).toBe('mock');
    expect(() => loadWorkerEnv({ ...base, EMAIL_PROVIDER: 'resend' })).toThrow();
  });

  it('emails only contacts without a Meta channel', () => {
    expect(prefersEmailDelivery('a@b.co', 'MANUAL')).toBe(true);
    expect(prefersEmailDelivery('a@b.co', 'SANDBOX')).toBe(true);
    expect(prefersEmailDelivery('a@b.co', 'WHATSAPP')).toBe(false);
    expect(prefersEmailDelivery(null, 'MANUAL')).toBe(false);
  });
});

describe('email messages', () => {
  it('localizes reminders in HY / RU / EN with date, time and address', () => {
    const input = {
      businessName: 'Aura',
      serviceName: 'Haircut',
      localDate: '2026-12-20',
      localTime: '14:30',
      businessAddress: '1 Abovyan St',
    };
    expect(reminderEmail('hy', '24h', input).text).toContain('2026-12-20 14:30');
    expect(reminderEmail('hy', '24h', input).subject).toContain('Aura');
    expect(reminderEmail('ru', '2h', input).text).toContain('Адрес: 1 Abovyan St');
    expect(reminderEmail('en', '2h', { ...input, businessAddress: null }).text).not.toContain(
      'Address',
    );
  });

  it('manager waitlist email carries the customer name but never their contact details', () => {
    const email = waitlistManagerEmail('en', {
      businessName: 'Aura',
      customerName: 'Anna',
      serviceName: null,
      preferredDate: '2026-12-20',
      preferredTimeNote: 'after 18:00',
      dashboardUrl: 'https://app.example.com/bookings?tab=waitlist',
    });
    expect(email.text).toContain('Anna');
    expect(email.text).toContain('2026-12-20, after 18:00');
    expect(email.text).toContain('any service');
  });
});
