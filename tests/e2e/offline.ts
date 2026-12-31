import { test } from '@playwright/test';
import { createServer, request, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';

// Some engines still allow fetch() inside a service worker after setOffline.
// Give each test its own loopback origin and stop it at the network boundary.
// Other tests and the Cloudflare emulator remain available.
type Origin = {
  imageRequests: string[];
  url: string;
  stop: () => Promise<void>;
  legacyWorker: (active: boolean) => void;
  directoryMirror: (origin: string) => void;
  intercept: (handler: (path: string, response: ServerResponse) => boolean) => void;
};

export const pwa = test.extend<{ origin: Origin; disconnect: () => Promise<void> }>({
  serviceWorkers: 'allow',
  origin: async ({}, use, info) => {
    const upstream = new URL(info.project.use.baseURL!);
    let legacy = false;
    let mirror: string | undefined;
    let intercept: Parameters<Origin['intercept']>[0] | undefined;
    const imageRequests: string[] = [];
    const thumbnail = readFileSync('static/favicon.png');
    const server = createServer((req, res) => {
      if (intercept?.(req.url || '', res)) return;
      // SW image fetches bypass page.route. Keep the synthetic gallery on
      // loopback so an upstream 404 cannot withdraw the test artwork.
      if (req.url?.startsWith('/image/') && /\/410(?:[01]\d|2[0-3])_p0_/.test(req.url)) {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': thumbnail.length });
        res.end(thumbnail);
        return;
      }
      if (
        req.url &&
        /^\/image\/(?:c\/[a-z0-9_]+\/)?(?:img-master|img-original)\/img\/2026\/07\/0[12]\/10\/30\/02\/889900_p[01](?:_master1200)?\.(?:png|jpg|webp|avif)$/.test(
          req.url,
        )
      ) {
        imageRequests.push(req.url);
        const size = req.url.includes('/07/02/') ? 512 : 192;
        const bytes = readFileSync('static/icons/android-chrome-' + size + 'x' + size + '.png');
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': bytes.length,
          'Cache-Control': 'public, max-age=300',
        });
        setTimeout(() => res.end(bytes), 50);
        return;
      }
      if (legacy && req.url === '/service-worker.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
        res.end(`
          const name = 'pixiviz-precache-v2-' + self.registration.scope;
          self.addEventListener('install', (event) => event.waitUntil((async () => {
            const cache = await caches.open(name);
            await cache.put('/index.html', new Response('<title>Legacy</title>', {
              headers: { 'content-type': 'text/html' }
            }));
            const files = await caches.open('static-files');
            await files.put('/js/app.js', new Response('legacy'));
          })()));
          self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
          self.addEventListener('fetch', event => {
            if (event.request.mode === 'navigate') event.respondWith(caches.match('/index.html'));
          });
        `);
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
          // Each loopback mirror gets a random port after the app was built.
          if (mirror && req.url === '/shell') {
            const meta = JSON.parse(String(reply.headers['x-pixiviz-shell']));
            meta.recoveryEndpoint = mirror + '/jdc';
            reply.headers['x-pixiviz-shell'] = JSON.stringify(meta);
          }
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
        imageRequests,
        directoryMirror: (value) => {
          mirror = value;
        },
        intercept: (handler) => {
          intercept = handler;
        },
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
