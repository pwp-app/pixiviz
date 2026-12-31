import { version } from '$app/env';
import { self } from '$app/service-worker';
import { discover } from '#jindan';
import integrity from 'virtual:pixiviz-integrity';
import { readBytes } from '../../core/image/format';
import { decodeSettings, publicDirectory, type Boot, type ShellInfo } from '../lib/directory';

export const recoveryPath = '/shell';

export function assetIntegrity(path: string) {
  if (integrity[path]) return 'sha256-' + integrity[path][1];
}

// Only public routes with universal loads can start without the server.
// In particular, never turn account/admin, search or share URLs into a CSR fallback.
export function canRecover(path: string) {
  return /^\/(?:rank|(?:pic|artist)\/[1-9]\d{0,14})?$/.test(path);
}

export async function missingFiles(cache: Cache, paths: string[]) {
  const present = new Set((await cache.keys()).map((key) => key.url));
  return paths.filter((path) => !present.has(self.location.origin + path));
}

async function restore(cache: Cache, path: string, origins: string[], signal: AbortSignal) {
  const [length, hash] = integrity[path];
  const js = path.endsWith('.js');
  for (const origin of origins) {
    signal.throwIfAborted();
    try {
      const response = await fetch(origin + path, {
        credentials: 'omit',
        mode: 'cors',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      });
      const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
      if (
        response.status !== 200 ||
        !response.body ||
        !(js ? mime === 'text/javascript' || mime === 'application/javascript' : mime === 'text/css')
      ) {
        void response.body?.cancel();
        continue;
      }
      const bytes = await readBytes(response.body, length);
      if (bytes.length !== length) continue;
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== hash) continue;
      // Keep the original same-origin URL as the base for relative imports.
      // No foreign response headers, redirects or cookies travel with it.
      await cache.put(path, new Response(bytes, { headers: { 'content-type': mime } }));
      return;
    } catch {
      // Try the next mirror within the shared deadline.
    }
  }
  throw new Error('No matching client asset');
}

// Eviction alone need not give up a usable SSR response. Try the normal
// static host first and only ask mirrors for files that actually failed.
export async function repairLocal(cache: Cache, missing: string[]) {
  if (!missing.length) return missing;
  const signal = AbortSignal.timeout(2000);
  const results = await Promise.allSettled(
    missing.map((path) => restore(cache, path, [self.location.origin], signal)),
  );
  return missing.filter((_, index) => results[index].status === 'rejected');
}

// Decide on the document before the browser can preload or execute any SSR
// modules. The cached template is anonymous and belongs to this worker build.
export async function recover(cache: Cache, missing: string[], mode: 'local' | 'ssr-error' | 'public') {
  const template = await cache.match(recoveryPath, { ignoreVary: true });
  const meta = template?.headers.get('x-pixiviz-shell');
  if (!template || !meta || template.headers.get('x-pixiviz-build') !== version) return;
  const info: ShellInfo = JSON.parse(meta);
  const local = () => {
    // Local routes can start immediately even when every directory is down.
    // The expired placeholder lets the window restore its own valid settings.
    return renderShell(template, {
      directory: publicDirectory({}, 0, 0),
      endpoints: info.endpoints,
      mail: info.mail,
      recovered: 'cache',
    });
  };
  if (mode === 'local' && !missing.length) return local();
  const result = await discover({
    app: 'pixiviz',
    origin: self.location.origin,
    // Keep the normal endpoint list (and its revision cache key) unchanged.
    endpoints: info.recoveryEndpoint ? [...info.endpoints, info.recoveryEndpoint] : info.endpoints,
    decode: decodeSettings,
    timeout: 2500,
  }).catch(() => undefined);
  if (!result) {
    // The server can still serve /v1 even when both SSR and /jdc fail.
    // Never source missing code from unverified or expired settings.
    if (mode === 'ssr-error' && !missing.length) return local();
    return;
  }
  const { directory } = result;
  if (info.expiresAt > Date.now() && directory.revision < info.revision) return;
  // A same-origin API can outlive an SSR failure. Only a migration-only
  // directory needs the offline page with backup and new-site links.
  if (
    directory.sites[0] &&
    directory.sites[0] !== self.location.origin &&
    !directory.services.api?.length &&
    !directory.services.assets?.length
  )
    return;
  if (missing.length) {
    const mirrors = (directory.services.assets || []).filter((origin) => origin !== self.location.origin);
    if (!mirrors.length) return;
    const signal = AbortSignal.timeout(Math.max(0, Math.min(5000, directory.expiresAt - Date.now())));
    await Promise.all(missing.map((path) => restore(cache, path, mirrors, signal)));
  }
  if (directory.expiresAt <= Date.now()) return;
  return renderShell(template, { directory, endpoints: info.endpoints, mail: info.mail });
}

async function renderShell(template: Response, data: Boot) {
  const encoded = encodeURIComponent(JSON.stringify(data));
  const html = (await template.text()).replace(
    '<head>',
    `<head><meta name="pixiviz-recovery" content="${encoded}">`,
  );
  const headers = new Headers(template.headers);
  for (const name of ['content-length', 'content-encoding', 'etag', 'x-pixiviz-shell']) headers.delete(name);
  return new Response(html, { headers });
}
