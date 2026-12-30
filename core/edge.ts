// Always use the incoming zone. Only internal, normalized keys go here, never
// an inbound Request with its cookies, Authorization, Origin or search string.
export interface EdgeStore {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  delete(key: string): Promise<boolean>;
}
export type WaitUntil = (task: Promise<unknown>) => void;
export const defaultCache = () => (globalThis as { caches?: { default?: EdgeStore } }).caches?.default;
export type EdgeCache = ReturnType<typeof edgeCache>;

export function edgeCache(origin: string, waitUntil: WaitUntil, cache = defaultCache()) {
  if (!cache) return;
  const url = (key: string) => origin + '/_pixiviz/cache/1/' + key;
  return {
    async get(key: string) {
      try {
        const hit = await cache.match(url(key));
        if (hit?.status === 200) return hit;
      } catch {
        // Cache errors are misses. They must not affect authorization checks.
      }
      return null;
    },
    put(key: string, json: string, seconds: number) {
      if (!(seconds >= 1) || json.length > 1024 * 1024) return;
      const response = new Response(json, {
        headers: {
          'content-type': 'application/json',
          'cache-control': 'public, max-age=' + Math.floor(seconds),
        },
      });
      waitUntil(cache.put(url(key), response).catch(() => {}));
    },
    async delete(key: string) {
      await cache.delete(url(key)).catch(() => {});
    },
  };
}
