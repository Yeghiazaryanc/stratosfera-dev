import { ErrorResponseSchema } from '@stratosfera/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { createLogger } from '../lib/logger';
import type { HealthChecks } from '../routes/health';

const logger = createLogger({ level: 'silent' });

const healthy: HealthChecks = {
  postgres: () => Promise.resolve(),
  redis: () => Promise.resolve(),
};

function build(checks: HealthChecks = healthy, readinessTimeoutMs?: number) {
  return createApp({
    logger,
    checks,
    ...(readinessTimeoutMs !== undefined && { readinessTimeoutMs }),
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('GET /health/live', () => {
  it('returns 200 { status: "ok" } with a generated correlation id', async () => {
    const res = await request(build()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-correlation-id']).toMatch(UUID_RE);
  });
});

describe('GET /health/ready', () => {
  it('returns 200 when Postgres and Redis are healthy', async () => {
    const res = await request(build()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      components: { postgres: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('returns 503 with degraded component info and no internals when a check fails', async () => {
    const res = await request(
      build({
        postgres: () => Promise.resolve(),
        redis: () => Promise.reject(new Error('ECONNREFUSED 127.0.0.1:6380 secret-detail')),
      }),
    ).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      status: 'degraded',
      components: { postgres: { status: 'up' }, redis: { status: 'down', reason: 'error' } },
    });
    expect(res.text).not.toMatch(/ECONNREFUSED|secret-detail|stack|at /);
  });

  it('marks a hanging check as timed out', async () => {
    const neverSettles = () => new Promise<void>(() => undefined);
    const res = await request(build({ postgres: neverSettles, redis: healthy.redis }, 50)).get(
      '/health/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      components: { postgres: { status: 'down', reason: 'timeout' }, redis: { status: 'up' } },
    });
  });
});

describe('correlation id', () => {
  it('echoes a valid client-supplied x-correlation-id', async () => {
    const res = await request(build())
      .get('/health/live')
      .set('x-correlation-id', 'client-req_123.abc');
    expect(res.headers['x-correlation-id']).toBe('client-req_123.abc');
  });

  it('replaces an invalid x-correlation-id with a fresh UUID', async () => {
    const res = await request(build())
      .get('/health/live')
      .set('x-correlation-id', 'bad id<script>');
    expect(res.headers['x-correlation-id']).toMatch(UUID_RE);
  });
});

describe('error envelope', () => {
  it('returns the unified 404 envelope with the correlation id', async () => {
    const res = await request(build())
      .get('/does-not-exist')
      .set('x-correlation-id', 'corr-404-test');
    expect(res.status).toBe(404);
    const body = ErrorResponseSchema.parse(res.body);
    expect(body.error).toEqual({
      code: 'NOT_FOUND',
      message: 'Route not found',
      correlationId: 'corr-404-test',
    });
  });

  it('maps malformed JSON to a 400 envelope without a stack trace', async () => {
    const res = await request(build())
      .post('/health/live')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    const body = ErrorResponseSchema.parse(res.body);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(res.text).not.toMatch(/SyntaxError|at /);
  });
});
