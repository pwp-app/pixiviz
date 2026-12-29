import { self } from '$app/service-worker';
import { immutable, assets } from '$app/manifest';
import { version } from '$app/env';
import { publicPath } from '../lib/links';
import { policyHash } from '../../core/safety/version';

const prefix = 'pixiviz-v2-';
const shell = prefix + 'shell-' + version;
const thumbnails = prefix + 'thumbs-' + policyHash;
const offline = '/offline';
const pages = new Set([offline, '/history', '/collection']);
const absolute = ({ path }: { path: string }) => new URL(path, self.location.href).pathname;
const versioned = new Set(immutable.map(absolute));
const files = new Set([
  ...versioned,
  ...assets.map(absolute).filter((path) => /^\/(?:icons\/|favicon\.png)/.test(path)),
]);
const maxImages = 120;
const maxSize = 512 * 1024;
const fresh = 300000;
const offlineLife = 24 * 60 * 60 * 1000;

async function install() {
  const cache = await caches.open(shell);
  // All HTML here is an anonymous shell. The account, search, /jdc and API
  // endpoints, artwork pages and originals never enter the service worker.
  await cache.addAll(
    [...files, ...pages].map(
      (path) =>
        new Request(path, {
          credentials: 'omit',
          // Reuse hashed assets loaded by the page. HTML and icons keep their
          // names between releases and always need a fresh response.
          cache: versioned.has(path) ? 'force-cache' : 'reload',
          redirect: 'error',
        }),
    ),
  );
}

self.addEventListener('install', (event) => event.waitUntil(install()));
self.addEventListener('message', (event) => {
  if (event.data === 'activate' && event.origin === self.location.origin) event.waitUntil(self.skipWaiting());
});
// Older Vue/Workbox builds cached raw API responses and original archives.
// Only retire entries that match BOTH the old cache name and the known host.
// Keep unrelated apps, browser databases and personal backups intact.
async function retireLegacy() {
  const images = /^https:\/\/pixiv-image(?:-[a-z]{2})?\.pwp\.link\//;
  const legacy = new Map([
    ['api-return', /^https:\/\/pixiviz-api-[a-z]{2}\.pwp\.link\//],
    ['pic-master', images],
    ['artist-avatar', images],
    ['ugoira-zip', images],
  ]);
  for (const name of await caches.keys()) {
    const pattern = legacy.get(name);
    if (!pattern) continue;
    const cache = await caches.open(name);
    const keys = await cache.keys();
    const obsolete = keys.filter((item) => pattern.test(item.url));
    if (!obsolete.length) continue;
    if (keys.length === obsolete.length) {
      await caches.delete(name);
      continue;
    }
    for (let i = 0; i < obsolete.length; i += 32) {
      await Promise.all(obsolete.slice(i, i + 32).map((key) => cache.delete(key, { ignoreVary: true })));
    }
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(retireLegacy().catch(() => {}));
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(prefix) && name !== shell && name !== thumbnails) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function navigate(request: Request, path: string) {
  const cache = await caches.open(shell);
  // Opening the offline page after a navigation timeout must not wait for
  // that same unresponsive domain a second time.
  if (path === offline) {
    const hit = await cache.match(offline);
    if (hit) return hit;
  }
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), pages.has(path) ? 4000 : 16000);
  try {
    const result = await fetch(request, { signal: timeout.signal });
    if (result.status < 500) return result;
  } catch {
    /* offline */
  } finally {
    clearTimeout(timer);
  }
  if (pages.has(path)) {
    const hit = await cache.match(path);
    if (hit) return hit;
  }
  if (path !== offline) {
    const url = new URL(offline, self.location.origin);
    const from = publicPath(path);
    if (from !== '/') url.searchParams.set('from', from);
    return Response.redirect(url, 302);
  }
  return new Response('暂时无法连接，请联网后重试。', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

let queue = Promise.resolve();
async function thumbnail(event: FetchEvent) {
  const request = event.request;
  const cache = await caches.open(thumbnails);
  const hit = await cache.match(request);
  const age = Date.now() - Number(hit?.headers.get('x-saved-at'));
  if (hit && age >= 0 && age < fresh) return hit;
  let result: Response;
  try {
    result = await fetch(request);
  } catch (error) {
    if (hit && age >= 0 && age < offlineLife) return hit;
    if (hit) await cache.delete(request);
    throw error;
  }
  if (result.status === 403 || result.status === 404 || result.status === 410) {
    if (hit) await cache.delete(request);
    return result;
  }
  const size = Number(result.headers.get('content-length'));
  if (
    result.status === 200 &&
    !result.redirected &&
    size > 0 &&
    size <= maxSize &&
    /^image\//.test(result.headers.get('content-type') || '') &&
    !/no-store|private/i.test(result.headers.get('cache-control') || '')
  ) {
    const copy = result.clone();
    const headers = new Headers(copy.headers);
    headers.set('x-saved-at', String(Date.now()));
    const save = async () => {
      await cache.put(request, new Response(copy.body, { headers }));
      const entries = await cache.keys();
      await Promise.all(
        entries.slice(0, Math.max(0, entries.length - maxImages)).map((key) => cache.delete(key)),
      );
    };
    queue = queue.then(save).catch(() => {});
    event.waitUntil(queue);
  }
  return result;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range') || req.headers.has('authorization')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    if (/^\/(?:v1|image|account|jdc|\.well-known)(?:\/|$)/.test(url.pathname)) return;
    event.respondWith(navigate(req, url.pathname));
    return;
  }
  if (url.search) return;
  if (files.has(url.pathname)) {
    // Immutable same-origin modules are requested as CORS subresources by
    // import(), while precache GETs omit Origin. Only these fixed public paths
    // may ignore the preview server's Vary: Origin.
    event.respondWith(
      caches.match(url.href, { cacheName: shell, ignoreVary: true }).then((hit) => hit || fetch(req)),
    );
  } else if (
    req.destination === 'image' &&
    /^\/image\/c\/[^/]+\/(?:img-master|custom-thumb)\//.test(url.pathname)
  ) {
    event.respondWith(thumbnail(event));
  }
});
