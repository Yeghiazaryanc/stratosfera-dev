import { once } from 'node:events';
import { connect } from 'node:net';
import express from 'express';
import multer from 'multer';
import { expect, it } from 'vitest';
import { clientGoneSignal } from '../modules/shared/file-parse-errors';

/** Real sockets: only they show when Node emits `close` after a multipart body. */
it('aborts when the client disconnects, but not after a normal upload', async () => {
  const seen: AbortSignal[] = [];
  let entered: () => void = () => undefined;
  const app = express();
  app.post('/', multer().single('file'), async (req, res) => {
    const signal = clientGoneSignal(res);
    seen.push(signal);
    entered();
    if (req.query.hang === '1') {
      await once(signal, 'abort');
      return;
    }
    // `req` has closed by now; the response has not.
    if (!req.closed) await once(req, 'close');
    res.json({ aborted: signal.aborted });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no TCP address');
  const { port } = address;
  try {
    const body = new FormData();
    body.append('file', new Blob(['name,price\nA,1\n']), 'a.csv');
    const res = await fetch(`http://127.0.0.1:${String(port)}/`, { method: 'POST', body });
    expect(await res.json()).toEqual({ aborted: false });
    expect(seen[0]?.aborted).toBe(false);

    const inHandler = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const part =
      '--b\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\nx\r\n--b--\r\n';
    const socket = connect(port, '127.0.0.1');
    socket.write(
      `POST /?hang=1 HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: ${String(part.length)}\r\n\r\n${part}`,
    );
    await inHandler;
    const signal = seen[1];
    expect(signal?.aborted).toBe(false);
    socket.destroy();
    await expect.poll(() => signal?.aborted).toBe(true);
  } finally {
    server.close();
  }
});
