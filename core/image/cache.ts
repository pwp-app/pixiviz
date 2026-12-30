import { defaultCache, type EdgeStore, type WaitUntil } from '../edge';
import { isDownloadPath } from '../images';
import { policyHash } from '../safety/version';
import { canConvert, readBytes, type Bytes, type Convert, type Format } from './format';

const MiB = 1024 * 1024;
export const previewLimit = 3 * MiB;
const ttl = 300;
const expiry = 'x-pixiviz-preview-expires';
type Entry = { bytes: Bytes; headers: Headers; expires: number };
type Options = { maxSize?: number; cache?: EdgeStore };

export function cacheSize(value: string | undefined, worker = false) {
  const fallback = (worker ? 4 : 32) * MiB;
  if (!value || !/^\d+$/.test(value)) return fallback;
  return Math.min(Number(value), (worker ? 8 : 512) * MiB);
}

export function previewRequest(request: Request, path: string) {
  return (
    request.method === 'GET' &&
    !isDownloadPath(path) &&
    request.headers.get('accept') !== 'application/octet-stream' &&
    !['range', 'if-range', 'if-none-match', 'if-modified-since'].some((h) => request.headers.has(h))
  );
}

export type PreviewCache = ReturnType<typeof previews>;
export function previews(
  waitUntil?: WaitUntil,
  { cache = defaultCache(), maxSize = cacheSize(undefined, !!cache) }: Options = {},
) {
  const entries = new Map<string, Entry>();
  let used = 0;
  let buffering = 0;
  const remove = (key: string) => {
    const old = entries.get(key);
    if (old) used -= old.bytes.byteLength;
    entries.delete(key);
  };
  function save(key: string, entry: Entry) {
    remove(key);
    const size = entry.bytes.byteLength;
    if (size > maxSize || !size || entry.expires <= Date.now()) return;
    while (used + size > maxSize || entries.size >= 512) remove(entries.keys().next().value!);
    entries.set(key, entry);
    used += size;
  }

  // Bound transient reads across concurrent requests too. Unknown or large
  // lengths stay streaming and are never cloned for either cache.
  async function capture(result: Response, background: boolean, format?: Format, convert?: Convert) {
    const headers = new Headers(result.headers);
    const length = Number(headers.get('content-length'));
    const mime = headers.get('content-type') || '';
    if (
      !result.body ||
      result.status !== 200 ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      length > previewLimit ||
      buffering + length > 6 * MiB ||
      !/^image\/(?:jpeg|jpg|png|gif|webp|avif)$/.test(mime) ||
      /private|no-store|no-cache/i.test(headers.get('cache-control') || '') ||
      headers.has('set-cookie') ||
      headers.has('content-range')
    )
      return;

    buffering += length;
    try {
      const body = background ? result.clone().body! : result.body;
      let bytes = await readBytes(body, length);
      if (bytes.length !== length) throw new Error('Invalid image length');
      if (format && convert && canConvert(bytes, mime)) {
        try {
          const encoded = await convert(bytes, format);
          if (encoded?.length && encoded.length < length) {
            bytes = encoded;
            headers.set('content-type', 'image/' + format);
            headers.set('content-length', String(bytes.length));
            for (const name of ['etag', 'last-modified', 'accept-ranges']) headers.delete(name);
          }
        } catch {
          // Fall back to the original bytes on unsupported input or codec failure.
        }
      }
      return { bytes, headers };
    } finally {
      buffering -= length;
    }
  }

  const respond = (entry: Pick<Entry, 'headers' | 'bytes'>) =>
    new Response(entry.bytes, { headers: entry.headers });
  // Workers pass the original stream through immediately. Capture a bounded
  // copy before CORS is applied. An interrupted copy can never enter the LRU.
  async function populate(
    key: string,
    result: Response,
    edgeExpiry?: number,
    format?: Format,
    convert?: Convert,
  ) {
    const background = !!waitUntil && !convert;
    const task = capture(result, background, format, convert).then(async (entry) => {
      if (!entry) return;
      const expires = edgeExpiry ?? Date.now() + ttl * 1000;
      save(key, { ...entry, expires });
      if (cache && edgeExpiry === undefined) {
        const copy = respond(entry);
        copy.headers.set(expiry, String(expires));
        await cache.put(key, copy).catch(() => {});
      }
      return entry;
    });
    if (background) {
      waitUntil(task.catch(() => {}));
      return result;
    }
    const entry = await task;
    return entry ? respond(entry) : result;
  }
  return {
    key(request: Request, path: string, format?: Format, policy = policyHash) {
      if (!previewRequest(request, path)) return;
      const url = new URL(request.url);
      url.searchParams.set('policy', policy);
      if (format) url.searchParams.set('format', format);
      return url.href;
    },
    async read(key: string) {
      const hit = entries.get(key);
      if (hit) {
        entries.delete(key);
        if (hit.expires > Date.now()) {
          entries.set(key, hit); // A read promotes the entry without extending its lifetime.
          return respond(hit);
        }
        used -= hit.bytes.byteLength;
      }
      const cached = await cache?.match(key).catch(() => undefined);
      if (!cached) return;
      const expires = Number(cached.headers.get(expiry));
      if (cached.status !== 200 || !(expires > Date.now()) || cached.headers.has('set-cookie')) {
        void cached.body?.cancel();
        return;
      }
      const headers = new Headers(cached.headers);
      headers.delete(expiry);
      const response = new Response(cached.body, { headers });
      if (!maxSize || Number(headers.get('content-length')) > maxSize) return response;
      try {
        return await populate(key, response, expires);
      } catch {
        // An incomplete edge object is a miss.
      }
    },
    async write(key: string, result: Response, format?: Format, convert?: Convert) {
      if (!cache && !convert && Number(result.headers.get('content-length')) > maxSize) return result;
      return populate(key, result, undefined, format, convert);
    },
  };
}
