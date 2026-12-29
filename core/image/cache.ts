import { policyHash } from '../safety/version';

type CacheAdapter = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, value: Response): Promise<void>;
};
type Entry = { bytes: ArrayBuffer; headers: Headers; expires: number };

// Local and standalone processes keep only small public previews in memory.
// On Workers the native per-datacenter Cache API is used instead.
function memory(limit = 32 * 1024 * 1024): CacheAdapter {
  const entries = new Map<string, Entry>();
  let used = 0;
  const remove = (key: string) => {
    const old = entries.get(key);
    if (old) used -= old.bytes.byteLength;
    entries.delete(key);
  };
  return {
    async match(key) {
      const hit = entries.get(key);
      if (!hit) return;
      if (hit.expires <= Date.now()) {
        remove(key);
        return;
      }
      return new Response(hit.bytes, { headers: hit.headers });
    },
    async put(key, response) {
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > limit) return;
      remove(key);
      while (used + bytes.byteLength > limit || entries.size >= 512) remove(entries.keys().next().value!);
      entries.set(key, { bytes, headers: new Headers(response.headers), expires: Date.now() + 300000 });
      used += bytes.byteLength;
    },
  };
}

export type PreviewCache = ReturnType<typeof previews>;
export function previews(waitUntil?: (task: Promise<unknown>) => void) {
  const cache = (globalThis as { caches?: { default?: CacheAdapter } }).caches?.default ?? memory();
  return {
    key(request: Request, path: string) {
      if (
        request.method !== 'GET' ||
        request.headers.has('range') ||
        request.headers.has('if-none-match') ||
        request.headers.has('if-modified-since') ||
        /\/(?:img-original|img-zip-ugoira)\//.test(path)
      )
        return;
      const url = new URL(request.url);
      url.searchParams.set('policy', policyHash);
      return url.href;
    },
    async read(key: string) {
      const cached = await cache.match(key).catch(() => undefined);
      // Response headers from the Cache API may be immutable. Apply CORS
      // outside the cache, per request, never re-use another origin's header.
      if (cached?.status === 200) return new Response(cached.body, { headers: cached.headers });
    },
    write(key: string, result: Response) {
      const length = Number(result.headers.get('content-length'));
      if (result.status !== 200 || !length || length > 3 * 1024 * 1024) return;
      const task = cache.put(key, result.clone()).catch(() => {});
      waitUntil?.(task);
    },
  };
}
