import { ErrorResponseSchema } from '@stratosfera/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildTestApp, createCapturingLogger } from './helpers/test-app';

/** Every 4-character piece: V8 quotes only ~10 characters around the bad token. */
function fragments(secret: string): string[] {
  return Array.from({ length: secret.length - 3 }, (_, i) => secret.slice(i, i + 4));
}

function parseFailure(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err: unknown) {
    return err;
  }
}

describe('malformed JSON logging', () => {
  const SENTINEL = 'Zq7#Wx9!Kv3@Jt5';

  it.each([
    ['an unquoted password', `{"email":"a@b.co","password":${SENTINEL}}`],
    ['a truncated body', `{"email":"a@b.co","password":"${SENTINEL}`],
    ['a non-object body', SENTINEL],
  ])('login with %s → 400 and no trace of the payload in logs', async (_name, body) => {
    const { logger, output } = createCapturingLogger();
    const res = await request(buildTestApp({ logger }))
      .post('/api/v1/auth/login?next=private-query')
      .set('content-type', 'application/json')
      .set('x-correlation-id', 'corr-malformed-1')
      .send(body);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');

    const rejected = output()
      .split('\n')
      .find((line) => line.includes('request rejected'));
    expect(JSON.parse(rejected ?? '')).toMatchObject({
      statusCode: 400,
      type: 'entity.parse.failed',
      method: 'POST',
      path: '/api/v1/auth/login',
      correlationId: 'corr-malformed-1',
    });
    expect(rejected).not.toMatch(/"err"|"stack"|private-query/u);
    for (const piece of fragments(SENTINEL)) expect(output()).not.toContain(piece);
  });
});

describe('logger err serializer', () => {
  function logged(err: unknown): string {
    const { logger, output } = createCapturingLogger();
    logger.error({ err }, 'boom');
    return output();
  }

  it('drops bodies and credential headers at any depth and keeps the rest', () => {
    const err = Object.assign(new Error('upstream failed'), {
      code: 'E_UPSTREAM',
      body: 'leak-body',
      rawBody: Buffer.from('leak-raw'),
      headers: { Authorization: 'leak-auth', cookie: 'leak-cookie', 'x-request-id': 'req-1' },
      response: { body: 'leak-nested', status: 502 },
      // Shape of an ioredis command error for a BullMQ `queue.add`.
      command: { name: 'evalsha', args: ['sha', '{"text":"leak-job-data"}'] },
      custom: { toJSON: () => ({ body: 'leak-json', kept: true }) },
      inner: Object.assign(new Error('inner failure'), { body: 'leak-inner' }),
    });
    const line = logged(err);
    expect(line).not.toContain('leak-');
    expect(JSON.parse(line)).toMatchObject({
      err: {
        type: 'Error',
        message: 'upstream failed',
        code: 'E_UPSTREAM',
        headers: { 'x-request-id': 'req-1' },
        response: { status: 502 },
        command: { name: 'evalsha' },
        custom: { kept: true },
        inner: { message: 'inner failure' },
      },
    });
    // The original error is untouched.
    expect(err.body).toBe('leak-body');
    expect(err.headers.cookie).toBe('leak-cookie');
  });

  it('removes quoted input from a SyntaxError and from errors it caused', () => {
    const syntax = parseFailure('{"password":Zq7Wx9Kv3}');
    expect(String(syntax)).toContain('Zq7W');
    for (const err of [
      syntax,
      new Error('wrapper', { cause: syntax }),
      new AggregateError([new Error('member', { cause: syntax })], 'several'),
      Object.assign(new Error('holder'), { inner: syntax }),
    ]) {
      const line = logged(err);
      expect(line).not.toContain('Zq7W');
      expect(line).not.toContain('password');
    }
    expect(logged(new Error('wrapper', { cause: syntax }))).toContain('wrapper');
  });

  it('keeps message, stack and causes of ordinary errors, and survives cycles', () => {
    const err = new Error('outer', { cause: new Error('root cause') });
    const line = logged(err);
    expect(line).toContain('outer: root cause');
    expect(line).toContain('error-logging.test');

    const cyclic: Error & { self?: unknown } = new Error('cyclic');
    cyclic.self = cyclic;
    expect(logged(cyclic)).toContain('cyclic');
    expect(logged('plain string')).toContain('plain string');
  });
});
