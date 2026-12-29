// Copyright BackRunner and contributors. Apache-2.0
// The data-only runtime has no dependency on document, a bundler or storage.
export interface Directory<T> {
  schema: 2;
  app: string;
  revision: number;
  expiresAt: number;
  sites: string[];
  services: Record<string, string[]>;
  settings: T;
}

export type DirectoryOptions<T> = {
  app: string;
  origin: string;
  endpoints: string[];
  decode: (value: unknown) => T;
  cache?: Pick<Storage, 'getItem' | 'setItem'>;
  initial?: Directory<T>;
  request?: typeof fetch;
  timeout?: number;
  signal?: AbortSignal;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only the caller can establish trust in an endpoint. A directory may contain
// destination origins, never script, redirect instructions or new trust roots.
export function origins(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error('Invalid origin list');
  return [
    ...new Set(
      value.map((item) => {
        if (typeof item !== 'string' || item.length > 300) throw new Error('Invalid origin');
        const url = new URL(item);
        if (url.protocol !== 'https:' || ![url.origin, url.origin + '/'].includes(item)) {
          throw new Error('Expected a bare HTTPS origin');
        }
        return url.origin;
      }),
    ),
  ];
}

export function parseDirectory<T>(
  input: unknown,
  app: string,
  decode: DirectoryOptions<T>['decode'],
  now = Date.now(),
): Directory<T> {
  if (
    !isRecord(input) ||
    input.schema !== 2 ||
    !app ||
    app !== input.app ||
    typeof input.revision !== 'number' ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0 ||
    typeof input.expiresAt !== 'number' ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= now ||
    input.expiresAt > now + 31 * 86400000 ||
    !isRecord(input.services) ||
    Object.keys(input.services).length > 16
  ) {
    throw new Error('Invalid or expired directory');
  }
  const services: Record<string, string[]> = Object.create(null);
  for (const [key, list] of Object.entries(input.services)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(key)) throw new Error('Invalid service');
    services[key] = origins(list);
  }
  return {
    app,
    schema: 2,
    revision: input.revision,
    expiresAt: input.expiresAt,
    sites: origins(input.sites),
    services,
    settings: decode(input.settings),
  };
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    throw new Error('Expected a JSON directory');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing body');
  const decoder = new TextDecoder();
  let json = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      size += value.byteLength;
      if (size > 65536) throw new Error('Directory too large');
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function discover<T>(options: DirectoryOptions<T>): Promise<{
  directory: Directory<T>;
  source: 'network' | 'cache' | 'initial';
}> {
  const { origin, endpoints, app, decode, cache, request = fetch, signal } = options;
  if (endpoints.length > 8) throw new Error('Too many endpoints');
  const key = 'jindan:2:' + app + ':' + JSON.stringify([origin, endpoints]);
  let fallback: Directory<T> | undefined;
  let source: 'initial' | 'cache' = 'initial';
  if (options.initial && options.initial.expiresAt > Date.now()) {
    fallback = parseDirectory(options.initial, app, decode);
  }
  try {
    const stored = cache?.getItem(key);
    if (stored) {
      const cached = parseDirectory(JSON.parse(stored), app, decode);
      if (!fallback || cached.revision > fallback.revision) {
        fallback = cached;
        source = 'cache';
      }
    }
  } catch {
    /* Storage may be denied, full or obsolete. */
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, options.timeout ?? 3500);
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cancelled = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(new Error('Discovery cancelled')), { once: true }),
    );
    const candidates = [...new Set(endpoints)].map(async (endpoint) => {
      const url = new URL(endpoint, origin);
      if ((url.origin !== origin && url.protocol !== 'https:') || url.username || url.password || url.hash) {
        throw new Error('Untrusted endpoint');
      }
      const response = await request(url.href, {
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const result = await readJson(response);
      if (!isRecord(result) || result.code !== 0) throw new Error('Directory unavailable');
      const data = parseDirectory(result.data, app, decode);
      if (fallback && data.revision < fallback.revision) throw new Error('Obsolete revision');
      return data;
    });
    let directory = await Promise.race([Promise.any(candidates), cancelled]);
    // When both the old domain and a newer mirror are reachable, give the
    // mirror a short chance to publish its higher revision. A slow/offline
    // endpoint cannot hold a good response until the full request deadline.
    if (candidates.length > 1) {
      const available: Directory<T>[] = [];
      const completed = Promise.allSettled(candidates.map((job) => job.then((value) => available.push(value))));
      await Promise.race([
        completed,
        cancelled.catch(() => {}),
        new Promise<void>((resolve) => {
          settleTimer = setTimeout(resolve, 100);
        }),
      ]);
      for (const next of available) if (next.revision > directory.revision) directory = next;
    }
    signal?.throwIfAborted();
    if (directory.expiresAt <= Date.now()) throw new Error('Directory expired');
    try {
      cache?.setItem(key, JSON.stringify(directory));
    } catch {
      /* best effort */
    }
    return { directory, source: 'network' as const };
  } catch {
    signal?.throwIfAborted();
    if (fallback && fallback.expiresAt > Date.now()) return { directory: fallback, source };
    throw new Error('No valid directory');
  } finally {
    clearTimeout(timeout);
    clearTimeout(settleTimer);
    signal?.removeEventListener('abort', abort);
    abort();
  }
}

// A caller must present the link and obtain a user action. Only transfer a
// pathname. Never forward credentials, search parameters or URL fragments.
export function alternateSite(directory: Directory<unknown>, current: URL): string | undefined {
  const first = directory.sites[0];
  if (!first || first === current.origin || directory.expiresAt <= Date.now()) return;
  const target = new URL(origins([first])[0]);
  target.pathname = current.pathname;
  return target.href;
}
