import { randomUUID } from 'node:crypto';
import http, { type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpDrain } from '../lib/http-drain';
import { createLogger } from '../lib/logger';
import { createSseBroker } from '../modules/inbox/sse-broker';
import { createFakePubSub } from './helpers/test-app';

/** Node keeps an idle keep-alive socket for about 6 s; a drain must not wait for it. */
const FAST_MS = 1_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function listen(handler: RequestListener): Promise<{ server: Server; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
  });
  const address = server.address() as AddressInfo;
  return { server, port: address.port };
}

function keepAliveAgent(): http.Agent {
  const agent = new http.Agent({ keepAlive: true });
  cleanups.push(() => {
    agent.destroy();
  });
  return agent;
}

function get(port: number, agent: http.Agent): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, agent }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

async function elapsed(work: Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work;
  return performance.now() - started;
}

describe('http drain', () => {
  it('answers a request in flight, then closes its keep-alive socket at once', async () => {
    let release: () => void = () => undefined;
    let arrived: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => (arrived = resolve));
    const { server, port } = await listen((_req, res) => {
      release = () => res.end('done');
      arrived();
    });
    const drain = createHttpDrain(server);
    const response = get(port, keepAliveAgent());
    await inFlight;

    const closed = drain.close();
    release();
    expect(await elapsed(closed)).toBeLessThan(FAST_MS);
    expect(await response).toEqual({ status: 200, body: 'done' });
  });

  it('closes sockets that are already idle', async () => {
    const { server, port } = await listen((_req, res) => res.end('ok'));
    const drain = createHttpDrain(server);
    await get(port, keepAliveAgent());
    expect(await elapsed(drain.close())).toBeLessThan(FAST_MS);
  });

  it('is not held up by open SSE streams, including one that stopped reading', async () => {
    const broker = createSseBroker({
      subscriber: createFakePubSub(),
      logger: createLogger({ level: 'silent' }),
    });
    const app = express();
    const tenantId = randomUUID();
    let user = 0;
    app.get('/', (req, res) => {
      user += 1;
      broker.attach(req, res, { tenantId, userId: `u${String(user)}` });
    });
    const { server, port } = await listen(app);
    const drain = createHttpDrain(server);
    const agent = keepAliveAgent();
    const ended: Promise<void>[] = [];
    for (let i = 0; i < 5; i += 1) {
      await new Promise<void>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, agent }, (res) => {
            ended.push(
              new Promise((done) => {
                res.once('close', done);
              }),
            );
            res.on('error', () => undefined);
            // The last client never reads: its response is never consumed.
            if (i < 4) res.resume();
            resolve();
          })
          .on('error', reject);
      });
    }
    expect(broker.stats().clients).toBe(5);

    const closed = drain.close();
    broker.closeAll();
    expect(await elapsed(closed)).toBeLessThan(FAST_MS);
    await Promise.all(ended.slice(0, 4));
    expect(broker.stats().clients).toBe(0);
  });
});
