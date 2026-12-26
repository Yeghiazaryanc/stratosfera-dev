import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { S3ObjectStorage } from '../lib/storage/s3-storage';

let server: Server | undefined;

async function storageAgainst(handler: RequestListener): Promise<S3ObjectStorage> {
  server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return new S3ObjectStorage({
    bucket: 'bucket',
    region: 'auto',
    accessKeyId: 'test',
    secretAccessKey: 'test',
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    forcePathStyle: true,
    readTimeoutMs: 300,
  });
}

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

describe('S3 object reads', () => {
  it('returns a complete object', async () => {
    const storage = await storageAgainst((_req, res) => {
      res.end('hello');
    });
    expect((await storage.getObjectBuffer('key', 100)).toString()).toBe('hello');
  });

  it('gives up when the body stalls halfway', async () => {
    const storage = await storageAgainst((_req, res) => {
      res.writeHead(200, { 'content-length': '100' });
      res.write('only the start');
    });
    await expect(storage.getObjectBuffer('key', 1_000)).rejects.toThrow(/abort/iu);
  }, 3_000);

  it('gives up when no answer comes', async () => {
    const storage = await storageAgainst(() => undefined);
    await expect(storage.getObjectBuffer('key', 1_000)).rejects.toThrow(/abort/iu);
  }, 3_000);
});
