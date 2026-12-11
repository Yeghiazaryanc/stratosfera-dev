import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';

function captureLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { logger: createLogger({ level: 'info', destination }), lines };
}

describe('logger PII redaction', () => {
  it('redacts auth headers, cookies, secrets, phones and emails', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        req: { headers: { authorization: 'Bearer secret-jwt', cookie: 'sid=abc' } },
        user: { email: 'person@example.com', phone: '+37499000000', password: 'hunter2' },
        channel: { accessToken: 'at-123', refreshToken: 'rt-456', token: 'tk-789' },
      },
      'redaction check',
    );

    const output = lines.join('');
    for (const secret of [
      'secret-jwt',
      'sid=abc',
      'person@example.com',
      '+37499000000',
      'hunter2',
      'at-123',
      'rt-456',
      'tk-789',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED]');
  });
});
