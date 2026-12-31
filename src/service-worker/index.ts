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
const thumbnails = prefix + 'thumbs-' + policyHash + '-' + version;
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
  // One anonymous CSR document serves every eligible route. Never store the
  // server-rendered document, including its hydration data, for a later visit.
  await cache.addAll(
    [...files, recoveryPath].map(
      (path) =>
        new Request(path, {
          credentials: 'omit',
          integrity: assetIntegrity(path),
          cache: versioned.has(path) ? 'force-cache' : 'reload',
          redirect: 'error',
        }),
    ),
  );
  const template = await cache.match(recoveryPath, { ignoreVary: true });
  if (
    template?.headers.get('x-pixiviz-build') !== version ||
    !template.headers.has('x-pixiviz-shell') ||
    !template.headers.get('content-type')?.startsWith('text/html')
  ) {
    throw new Error('Missing or mismatched CSR shell');
  }
  await self.skipWaiting();
}

self.addEventListener('install', (event) => event.waitUntil(install()));

// Workbox used the package name and the registration scope for the precache.
// Its generic runtime cache names can also contain unrelated applications.
async function retireLegacy(names: string[]) {
  const images = /^https:\/\/pixiv-image(?:-[a-z]{2})?\.pwp\.link\//;
  const local = (url: string) => new URL(url).origin === self.location.origin;
  const legacy = new Map<string, (url: string) => boolean>([
    ['static-files', local],
    ['static-imgs', local],
    ['api-return', (url) => /^https:\/\/pixiviz-api-[a-z]{2}\.pwp\.link\//.test(url)],
    ['pic-master', (url) => images.test(url)],
    ['artist-avatar', (url) => images.test(url)],
    ['ugoira-zip', (url) => images.test(url)],
    ['gfont', (url) => url.startsWith('https://gfonts.pwp.link/')],
    ['sponsor-avatar', (url) => url.startsWith('https://pic1.afdiancdn.com/')],
    ['analytics', (url) => url.startsWith('https://analytics.alkinum.io/')],
  ]);
  for (const name of names) {
    if (name === shell || name === thumbnails) continue;
    if (name.startsWith(prefix) || name === 'pixiviz-precache-v2-' + self.registration.scope) {
      await caches.delete(name);
      continue;
    }
    const matches = legacy.get(name);
    if (!matches) continue;
    const cache = await caches.open(name);
    const keys = await cache.keys();
    const obsolete = keys.filter((item) => matches(item.url));
    if (keys.length === obsolete.length) {
      await caches.delete(name);
      continue;
    }
    for (let i = 0; i < obsolete.length; i += 32) {
      await Promise.all(obsolete.slice(i, i + 32).map((key) => cache.delete(key, { ignoreVary: true })));
    }
  }
}

async function refresh(client: WindowClient) {
  // A running SPA knows its current route, which can differ from client.url.
  // Vue/Workbox and early SvelteKit builds have no listener at all.
  const { port1, port2 } = new MessageChannel();
  const acknowledged = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 500);
    port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    client.postMessage({ type: 'pixiviz:activated', version }, [port2]);
  });
  port1.close();
  // Never wait for a navigation inside activate: its fetch may itself be
  // queued behind the completion of this event.
  if (!acknowledged) void client.navigate(client.url).catch(() => {});
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // skipWaiting transfers existing controlled windows before activate.
      // Snapshot before claim so first-time visitors don't load twice.
      const previous = await self.clients.matchAll({ type: 'window' });
      await self.clients.claim();
      await Promise.allSettled([caches.keys().then(retireLegacy), ...previous.map(refresh)]);
    })(),
  );
});

async function navigate(request: Request, path: string) {
  const localPage = pages.has(path);
  const cache = await caches.open(shell);
  const missing = localPage || canRecover(path) ? missingFiles(cache, code).catch(() => []) : undefined;
  let result: Response | undefined;
  // The offline redirect must not spend another timeout on the failed host.
  if (path !== offline) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), localPage ? 4000 : 16000);
    try {
      result = await fetch(request, { cache: 'no-store', signal: timeout.signal });
      if (result.status < 500) {
        if (!missing || result.status !== 200 || result.redirected) return result;
        // Never pair a newer deployment's SSR with the installed build's CSR.
        if (result.headers.get('x-pixiviz-build') !== version) return result;
      }
    } catch {
      /* offline */
    } finally {
      clearTimeout(timer);
    }
  }
  if (missing && (path !== offline || !(await missing).length)) {
    const gaps = await repairLocal(cache, await missing);
    if (result?.ok && !gaps.length) return result;
    const mode = localPage ? 'local' : result && result.status >= 500 ? 'ssr-error' : 'public';
    const recovered = await recover(cache, gaps, mode).catch(() => undefined);
    if (recovered) {
      void result?.body?.cancel();
      return recovered;
    }
    if (result?.ok) return result;
  }
  void result?.body?.cancel();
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
