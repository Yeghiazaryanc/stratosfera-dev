import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';

/** TCP proxy in front of the real Redis that can stop forwarding, like a stalled server. */
export async function createStallingProxy(redisUrl: string) {
  const target = new URL(redisUrl);
  const sockets = new Set<Socket>();
  const clients = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port || '6379'), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
    }
    clients.add(client);
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('proxy has no port');
  const { port }: AddressInfo = address;
  return {
    url: `redis://127.0.0.1:${String(port)}${target.pathname}`,
    stall() {
      for (const client of clients) {
        client.unpipe();
        client.pause();
      }
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}
