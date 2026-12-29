import { test } from '@playwright/test';
import { createServer, request } from 'node:http';
import { once } from 'node:events';

// Some engines still allow fetch() inside a service worker after setOffline.
// Give each test its own loopback origin and stop it at the network boundary.
// Other tests and the Cloudflare emulator remain available.
type Origin = { url: string; stop: () => Promise<void>; legacyWorker: (active: boolean) => void };

export const pwa = test.extend<{ origin: Origin; disconnect: () => Promise<void> }>({
  serviceWorkers: 'allow',
  origin: async ({}, use, info) => {
    const upstream = new URL(info.project.use.baseURL!);
    let legacy = false;
    const server = createServer((req, res) => {
      if (legacy && req.url === '/service-worker.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
        res.end("self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))");
        return;
      }
      const proxy = request(
        {
          hostname: upstream.hostname,
          port: upstream.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: upstream.host },
        },
        (reply) => {
          res.writeHead(reply.statusCode!, reply.headers);
          reply.on('error', () => res.destroy()).pipe(res);
        },
      );
      proxy.on('error', () => res.destroy());
      res.on('close', () => proxy.destroy());
      req.pipe(proxy);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const stop = async () => {
      if (!server.listening) return;
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    };
    try {
      await use({
        url: 'http://127.0.0.1:' + address.port,
        stop,
        legacyWorker: (active) => {
          legacy = active;
        },
      });
    } finally {
      await stop();
    }
  },
  baseURL: async ({ origin }, use) => use(origin.url),
  disconnect: async ({ context, origin }, use) => {
    await use(async () => {
      await origin.stop();
      await context.setOffline(true);
    });
  },
});
