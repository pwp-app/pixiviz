import { self } from '$app/service-worker';
import { immutable, assets } from '$app/manifest';
import { version } from '$app/env';
import { publicPath } from '../lib/links';
import { canStoreImageBytes, imageCacheIdentity, previewInfo } from '../lib/image-cache-guard';
import { readBytes } from '../../core/image/format';
import { policyHash } from '../../core/safety/version';
import { assetIntegrity, canRecover, missingFiles, recover, recoveryPath, repairLocal } from './recovery';

const prefix = 'pixiviz-v2-';
const shell = prefix + 'shell-' + version;
const thumbnails = prefix + 'thumbs-v3-' + policyHash;
const offline = '/offline';
const pages = new Set([offline, '/history', '/collection', '/about', '/privacy', '/tos']);
const absolute = ({ path }: { path: string }) => new URL(path, self.location.href).pathname;
const versioned = new Set(immutable.map(absolute));
const code = [...versioned].filter((path) => /\.(js|css)$/.test(path));
const files = new Set([
  ...versioned,
  ...assets.map(absolute).filter((path) => /^\/(?:icons\/|favicon\.png)/.test(path)),
]);
const maxImages = 256;
const maxSize = 512 * 1024;
const fresh = 7 * 24 * 60 * 60 * 1000;
const offlineLife = 30 * 24 * 60 * 60 * 1000;

async function install() {
  const cache = await caches.open(shell);
  // All HTML here is an anonymous shell. The account, search, /jdc and API
  // endpoints, artwork pages and originals never enter the service worker.
  await cache.addAll(
    [...files, ...pages, recoveryPath].map(
      (path) =>
        new Request(path, {
          credentials: 'omit',
          integrity: assetIntegrity(path),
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

// Migrate only the same moderation policy. Read at most one bounded body per
// slot, preserving its age so upgrading the app never renews an offline copy.
async function migratePreviews(names: string[]) {
  const sources = new Map<string, { cache: Cache; request: Request; revision: string }>();
  for (const name of [prefix + 'thumbs-' + policyHash, prefix + 'thumbs-v2-' + policyHash]) {
    if (!names.includes(name)) continue;
    const cache = await caches.open(name);
    for (const request of (await cache.keys()).slice(-maxImages)) {
      const url = new URL(request.url);
      if (/^\?format=(source|webp|avif)$/.test(url.search)) url.search = '';
      const image = imageCacheIdentity(url, self.location.origin);
      if (!image || (sources.get(image.key)?.revision || '') > image.revision) continue;
      sources.delete(image.key);
      sources.set(image.key, { cache, request, revision: image.revision });
    }
  }
  if (!sources.size) return;
  const target = await caches.open(thumbnails);
  for (const [key, source] of [...sources].slice(-maxImages)) {
    try {
      const response = await source.cache.match(source.request, { ignoreVary: true });
      if (!response) continue;
      const savedAt = Number(response.headers.get('x-saved-at'));
      const age = Date.now() - savedAt;
      if (!(age >= 0 && age < offlineLife)) continue;
      await savePreview(target, key, source.revision, response, savedAt);
    } catch {
      // An incomplete or evicted entry should not interrupt activation.
    }
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(retireLegacy().catch(() => {}));
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await migratePreviews(names).catch(() => {});
      for (const name of names) {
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
  const localPage = pages.has(path);
  const missing = localPage || canRecover(path) ? missingFiles(cache, code).catch(() => []) : undefined;
  let result: Response | undefined;
  try {
    result = await fetch(request, { signal: timeout.signal });
    if (result.status < 500) {
      if (!missing || result.status !== 200 || result.redirected) return result;
      // A newer deployment's SSR and modules must stay together, even if
      // the previous worker is still waiting for the user to update.
      if (result.headers.get('x-pixiviz-build') !== version) return result;
    }
  } catch {
    /* offline */
  } finally {
    clearTimeout(timer);
  }
  if (missing) {
    const gaps = await repairLocal(cache, await missing);
    if (result?.ok && !gaps.length) return result;
    // Already cached anonymous pages can open immediately without discovery.
    const recovered = (!localPage || gaps.length) && (await recover(cache, gaps).catch(() => undefined));
    if (recovered) {
      void result?.body?.cancel();
      return recovered;
    }
    if (result?.ok) return result;
  }
  void result?.body?.cancel();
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

type Preview = NonNullable<ReturnType<typeof imageCacheIdentity>>;
type PreviewResult = { response: Response; saving?: Promise<void> };
const pending = new Map<string, Promise<void>>();
let queue = Promise.resolve();
let availableSlots = 0;

// Keep the first response streaming. A concurrent request from another node
// waits for this slot's validated write, never for unrelated image downloads.
function servePreview(event: FetchEvent, url: URL, image: Preview) {
  const previous = pending.get(image.key) ?? Promise.resolve();
  const load = previous.then(() => mediaImage(event.request, url, image));
  const done = load
    .then(({ saving }) => saving)
    .catch(() => {})
    .finally(() => {
      if (pending.get(image.key) === done) pending.delete(image.key);
    });
  pending.set(image.key, done);
  event.waitUntil(done);
  event.respondWith(load.then(({ response }) => response));
}

async function mediaImage(request: Request, url: URL, { key, revision }: Preview): Promise<PreviewResult> {
  const sameOrigin = url.origin === self.location.origin;
  const accept = request.headers.get('accept');
  const cache = await caches.open(thumbnails);
  const stored = await cache.match(key);
  const savedRevision = stored?.headers.get('x-pixiviz-upload') || '';
  const hit = savedRevision === revision ? stored : undefined;
  const age = Date.now() - Number(hit?.headers.get('x-saved-at'));
  if (hit && age >= 0 && age < fresh) return { response: hit };

  let result: Response;
  try {
    result = sameOrigin
      ? await fetch(request)
      : await fetch(
          new Request(request.url, {
            mode: 'cors',
            headers: accept ? { Accept: accept } : {},
            credentials: 'omit',
            redirect: 'manual',
            referrerPolicy: 'no-referrer',
          }),
        );
  } catch (error) {
    if (hit && age >= 0 && age < offlineLife) return { response: hit };
    if (!sameOrigin && request.mode === 'no-cors') return { response: await fetch(request) };
    if (hit) await cache.delete(key);
    throw error;
  }

  if (result.status === 403 || result.status === 404 || result.status === 410) {
    if (stored && savedRevision <= revision) await cache.delete(key);
    return { response: result };
  }
  if (result.status >= 500 && hit && age >= 0 && age < offlineLife) {
    void result.body?.cancel();
    return { response: hit };
  }

  if (savedRevision <= revision && previewInfo(result, maxSize)) {
    return {
      response: result,
      saving: savePreview(cache, key, revision, result.clone()),
    };
  }
  return { response: result };
}

async function savePreview(
  cache: Cache,
  key: string,
  revision: string,
  copy: Response,
  savedAt = Date.now(),
) {
  const info = previewInfo(copy, maxSize);
  if (!info || !copy.body) return;
  const bytes = await readBytes(copy.body, info.length);
  if (!canStoreImageBytes(copy, bytes, maxSize)) return;
  // ETags, Vary and other source-specific headers cannot follow this copy
  // across proxy hosts. The actual MIME type travels with the stored bytes.
  const headers = new Headers({
    'content-type': info.mime,
    'content-length': String(bytes.byteLength),
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'x-pixiviz-upload': revision,
    'x-saved-at': String(savedAt),
  });
  const save = async () => {
    await cache.put(key, new Response(bytes, { headers }));
    if (--availableSlots < 0) {
      const entries = await cache.keys();
      // Trim in batches to keep the 256-entry bound without scanning on every write.
      if (entries.length > maxImages) {
        await Promise.all(
          entries.slice(0, entries.length - maxImages + 24).map((item) => cache.delete(item)),
        );
        availableSlots = 24;
      } else availableSlots = maxImages - entries.length;
    }
  };
  queue = queue.then(save).catch(() => {});
  return queue;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (
    req.method !== 'GET' ||
    req.cache === 'no-store' ||
    req.headers.get('accept') === 'application/octet-stream' ||
    ['range', 'if-range', 'if-none-match', 'if-modified-since', 'authorization'].some((h) =>
      req.headers.has(h),
    )
  )
    return;
  const url = new URL(req.url);
  if (req.destination === 'image') {
    const image = imageCacheIdentity(url, self.location.origin);
    if (image) return servePreview(event, url, image);
  }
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
  }
});
