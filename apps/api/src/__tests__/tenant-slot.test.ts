import { type AddressInfo, connect } from 'node:net';
import express, { type Express, type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeyedGate } from '../lib/keyed-gate';
import { createLogger } from '../lib/logger';
import { stepAsideDelayMs } from '../lib/step-aside';
import { correlationIdMiddleware } from '../middleware/correlation-id';
import { errorHandler } from '../middleware/error-handler';
import { singleFileUpload } from '../middleware/multipart';
import { tenantSlot } from '../middleware/tenant-slot';

describe('createKeyedGate', () => {
  it('caps each key and the total', () => {
    const gate = createKeyedGate({ perKey: 2, total: 3 });
    const a1 = gate.tryAcquire('a');
    expect(a1).not.toBeNull();
    expect(gate.tryAcquire('a')).not.toBeNull();
    expect(gate.tryAcquire('a')).toBeNull(); // per key
    expect(gate.tryAcquire('b')).not.toBeNull();
    expect(gate.tryAcquire('c')).toBeNull(); // total
    a1?.();
    expect(gate.tryAcquire('c')).not.toBeNull();
  });

  it('release works once: extra calls never free a slot of someone else', () => {
    const gate = createKeyedGate({ perKey: 1, total: 1 });
    const first = gate.tryAcquire('a');
    first?.();
    first?.();
    first?.();
    const second = gate.tryAcquire('a');
    expect(second).not.toBeNull();
    first?.();
    expect(gate.tryAcquire('a')).toBeNull();
    expect(gate.tryAcquire('b')).toBeNull();
  });
});

describe('stepAsideDelayMs', () => {
  it('waits 5 to 7 seconds', () => {
    expect(stepAsideDelayMs(undefined, () => 0)).toBe(5_000);
    expect(stepAsideDelayMs(undefined, () => 1)).toBe(7_000);
    expect(new Set(Array.from({ length: 20 }, () => stepAsideDelayMs())).size).toBeGreaterThan(1);
  });
});

const noChecks: RequestHandler = (_req, _res, next) => {
  next();
};

/** Upload route with a cap of one per tenant; the tenant comes from a header. */
function slotApp(before = noChecks) {
  const slot = tenantSlot(createKeyedGate({ perKey: 1 }));
  const state = {
    started: 0,
    finished: 0,
    work: (): Promise<void> => Promise.resolve(),
  };
  const app: Express = express();
  app.use(correlationIdMiddleware);
  app.use((req, _res, next) => {
    req.auth = { userId: 'u', tenantId: req.get('x-tenant') ?? 'a', role: 'OWNER' };
    next();
  });
  app.post(
    '/upload',
    before,
    slot.acquire,
    singleFileUpload({ field: 'file', maxBytes: 1_000, tooLargeMessage: 'too large' }),
    slot.run(async (_req, res) => {
      state.started += 1;
      try {
        await state.work();
      } finally {
        state.finished += 1;
      }
      res.json({ ok: true });
    }),
  );
  app.use(errorHandler(createLogger({ level: 'silent' })));
  return { app, state };
}

const upload = (target: Express | string, tenant = 'a', bytes = 10) =>
  request(target)
    .post('/upload')
    .set('x-tenant', tenant)
    .attach('file', Buffer.alloc(bytes, 1), 'f.bin');

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function listen(app: Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  const { port }: AddressInfo = address;
  return { port, url: `http://127.0.0.1:${String(port)}` };
}

/** Raw upload whose socket the test can cut; `complete` sends the whole body. */
function rawUpload(port: number, complete: boolean, extraHeaders = '') {
  const boundary = 'x-boundary';
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f"\r\nContent-Type: application/octet-stream\r\n\r\nhello\r\n--${boundary}--\r\n`;
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => socket.destroy());
  socket.write(
    `POST /upload HTTP/1.1\r\nHost: x\r\nx-tenant: a\r\n${extraHeaders}Content-Type: multipart/form-data; boundary=${boundary}\r\nContent-Length: ${String(body.length)}\r\n\r\n${complete ? body : body.slice(0, 60)}`,
  );
  return socket;
}

describe('tenantSlot', () => {
  it('answers 429 with Retry-After while the tenant is at its cap; others go on', async () => {
    const { app, state } = slotApp();
    const { url } = await listen(app);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    state.work = () => gate;
    const running = upload(url).then((res) => res.status);
    await vi.waitFor(() => {
      expect(state.started).toBe(1);
    });
    const refused = await upload(url);
    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toBe('5');
    expect(refused.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    state.work = () => Promise.resolve();
    expect((await upload(url, 'b')).status).toBe(200);
    open();
    expect(await running).toBe(200);
    expect((await upload(url)).status).toBe(200);
  });

  it('frees the slot after a rejected upload and after a failing handler', async () => {
    const { app, state } = slotApp();
    const { url } = await listen(app);
    expect((await upload(url, 'a', 5_000)).status).toBe(413);
    state.work = () => Promise.reject(new Error('boom'));
    await vi.waitFor(async () => {
      expect((await upload(url)).status).toBe(500);
    });
    state.work = () => Promise.resolve();
    expect((await upload(url)).status).toBe(200);
  });

  it('a client that disconnects does not free the slot before the work ends', async () => {
    const { app, state } = slotApp();
    const { port, url } = await listen(app);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    state.work = () => gate;
    const socket = rawUpload(port, true);
    await vi.waitFor(() => {
      expect(state.started).toBe(1);
    });
    const gone = new Promise<void>((resolve) => {
      socket.once('close', () => {
        resolve();
      });
    });
    socket.destroy();
    await gone;
    for (let i = 0; i < 5; i += 1) expect((await upload(url)).status).toBe(429);
    expect(state).toMatchObject({ started: 1, finished: 0 });
    open();
    state.work = () => Promise.resolve();
    await vi.waitFor(async () => {
      expect((await upload(url)).status).toBe(200);
    });
  });

  it('a client that disconnects during the checks before the slot takes none', async () => {
    let arrived = 0;
    let open: () => void = () => undefined;
    const checks = new Promise<void>((resolve) => (open = resolve));
    let leave: () => void = () => undefined;
    const left = new Promise<void>((resolve) => (leave = resolve));
    const { app, state } = slotApp((req, res, next) => {
      if (req.get('x-slow') === undefined) {
        next();
        return;
      }
      arrived += 1;
      res.once('close', () => {
        leave();
      });
      void checks.then(() => {
        next();
      });
    });
    const { port, url } = await listen(app);
    const socket = rawUpload(port, false, 'x-slow: 1\r\n');
    await vi.waitFor(() => {
      expect(arrived).toBe(1);
    });
    socket.destroy();
    await left; // 'close' has fired; only now does the request reach the slot
    open();
    await checks;
    for (let i = 0; i < 3; i += 1) expect((await upload(url)).status).toBe(200);
    expect(state.started).toBe(3);
  });

  it('a client that disconnects during the upload frees the slot and starts no work', async () => {
    const { app, state } = slotApp();
    const { port, url } = await listen(app);
    const socket = rawUpload(port, false);
    await vi.waitFor(async () => {
      expect((await upload(url)).status).toBe(429);
    });
    socket.destroy();
    await vi.waitFor(async () => {
      expect((await upload(url)).status).toBe(200);
    });
    expect(state.started).toBe(1);
  });
});
