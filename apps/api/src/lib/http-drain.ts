import type { Server } from 'node:http';

export interface HttpDrain {
  /** Stops accepting connections; resolves once in-flight requests are answered. */
  close(): Promise<void>;
}

/**
 * Graceful `server.close()` without the keep-alive wait. `closeIdleConnections()`
 * only sees sockets that are idle right now: a request still running at that
 * moment returns its socket to keep-alive, and `close()` then waits about 6 s
 * for it to time out. So idle sockets are closed again after every response.
 *
 * Long-lived responses (SSE) must be ended by their owner.
 */
export function createHttpDrain(server: Server): HttpDrain {
  let draining = false;
  server.prependListener('request', (_req, res) => {
    // A request that arrives on an open socket during the drain is its last one.
    if (draining) res.setHeader('Connection', 'close');
    res.once('close', () => {
      if (draining) server.closeIdleConnections();
    });
  });
  return {
    close() {
      draining = true;
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeIdleConnections();
      });
    },
  };
}
