import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { record, type Payload, type Responses, type Route } from '#core/contracts.ts';
import { restorePublic } from '#core/pixiv/public.ts';
import { policyHash } from '#core/safety/version.ts';

export type CacheParams = Record<string, string | number>;

interface StoredResponse {
  key: string;
  policy: string;
  route: Route;
  data: Payload;
  savedAt: number;
}

interface MemoryResponse extends StoredResponse {
  validated: true;
}

interface StoredDenial {
  id: number;
  expiresAt: number;
}

interface ApiCacheSchema extends DBSchema {
  responses: {
    key: string;
    value: StoredResponse;
    indexes: { savedAt: number };
  };
  denied: {
    key: number;
    value: StoredDenial;
  };
}

const DB_NAME = 'pixiviz-api-cache';
const MAX_MEMORY_ENTRIES = 160;
const MAX_IDB_ENTRIES = 360;
const MAX_DENIED_ENTRIES = 1024;
const OFFLINE_TTL = 24 * 3600_000;
const DENY_TTL = 24 * 3600_000;

const memory = new Map<string, MemoryResponse>();
const denied = new Map<number, number>();
const probed = new Set<number>();
const listeners = new Set<() => void>();

let clientActive = false;
let dbPromise: Promise<IDBPDatabase<ApiCacheSchema> | undefined> | undefined;
let pruneQueued = false;

export function freshTtl(route: Route, params: CacheParams): number {
  if (route === 'ugoira/meta') return 6 * 3600_000;
  if (route === 'illust/detail') return 2 * 3600_000;
  if (route === 'illust/rank') return params.date ? 12 * 3600_000 : 20 * 60_000;
  return 30 * 60_000;
}

export function swrTtl(route: Route, params: CacheParams): number {
  if (route === 'ugoira/meta' || route === 'illust/detail') return OFFLINE_TTL;
  if (route === 'illust/rank' && params.date) return OFFLINE_TTL;
  return 6 * 3600_000;
}

export function apiCacheKey(route: Route, params: CacheParams): string {
  const sorted = Object.entries(params)
    .filter(([, value]) => value !== '')
    .map(([k, v]) => [k, String(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = new URLSearchParams();
  for (const [k, v] of sorted) query.set(k, v);
  return policyHash + '\0' + route + '\0' + query.toString();
}

function getDb(): Promise<IDBPDatabase<ApiCacheSchema> | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined);
  return (dbPromise ??= openDB<ApiCacheSchema>(DB_NAME, 1, {
    upgrade(db) {
      const store = db.createObjectStore('responses', { keyPath: 'key' });
      store.createIndex('savedAt', 'savedAt');
      db.createObjectStore('denied', { keyPath: 'id' });
    },
    blocking(_current, _blocked, event) {
      (event.target as IDBDatabase | null)?.close();
      dbPromise = undefined;
    },
    terminated() {
      dbPromise = undefined;
    },
  }).catch(() => undefined));
}

export function isApiCacheActive(): boolean {
  return clientActive;
}

export function enableApiCache() {
  clientActive = true;
  void loadPersistedDenials();
}

async function loadPersistedDenials() {
  const db = await getDb();
  if (!db) return;
  try {
    const now = Date.now();
    const all = await db.getAll('denied');
    let added = false;
    const expired: number[] = [];
    for (const row of all) {
      if (
        !Number.isSafeInteger(row?.id) ||
        row.id <= 0 ||
        !Number.isFinite(row.expiresAt) ||
        row.expiresAt <= now
      ) {
        if (Number.isSafeInteger(row?.id)) expired.push(row.id);
        continue;
      }
      if (!denied.has(row.id)) {
        denied.set(row.id, row.expiresAt);
        added = true;
      }
    }
    if (expired.length) {
      const tx = db.transaction('denied', 'readwrite');
      await Promise.all([...expired.map((id) => tx.store.delete(id)), tx.done]);
    }
    if (added) notifyListeners();
  } catch {
    /* ignore storage errors */
  }
}

function notifyListeners() {
  for (const fn of listeners) fn();
}

export function onSuppressed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isWorkSuppressed(id: number, now = Date.now()): boolean {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  const expiresAt = denied.get(id);
  if (!expiresAt) return false;
  if (expiresAt <= now) {
    denied.delete(id);
    return false;
  }
  return true;
}

export function suppressWork(id: number, now = Date.now()): void {
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const already = isWorkSuppressed(id, now);
  const expiresAt = now + DENY_TTL;
  denied.set(id, expiresAt);
  while (denied.size > MAX_DENIED_ENTRIES) {
    const oldest = denied.keys().next().value;
    if (oldest === undefined) break;
    denied.delete(oldest);
  }
  // Evict exact-ID cache entries immediately.
  for (const route of ['illust/detail', 'ugoira/meta'] as const) {
    const key = apiCacheKey(route, { id });
    memory.delete(key);
    void getDb().then((db) => db?.delete('responses', key).catch(() => {}));
  }
  void getDb().then(async (db) => {
    if (!db) return;
    try {
      await db.put('denied', { id, expiresAt });
    } catch {
      /* ignore quota errors */
    }
  });
  if (!already) notifyListeners();
}

// Confirm an image 403/404 against the JSON error body before suppressing an
// artwork, so gateway challenges (`unavailable`) never hide legitimate works.
export async function probeImageDenial(
  path: string,
  id: number,
  send: typeof fetch = fetch,
): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id <= 0 || isWorkSuppressed(id) || probed.has(id)) return false;
  probed.add(id);
  try {
    const response = await send(path, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(4000),
    });
    if (response.status !== 403 && response.status !== 404 && response.status !== 410) {
      void response.body?.cancel();
      return false;
    }
    const contentType = response.headers.get('content-type') || '';
    if (!/application\/json/i.test(contentType)) {
      void response.body?.cancel();
      return false;
    }
    const body = record(await response.json());
    if (body.error === 'filtered' || body.error === 'not_found') {
      suppressWork(id);
      return true;
    }
  } catch {
    /* network errors never suppress works */
  }
  return false;
}

export function filterSuppressedPayload<R extends Route>(
  route: R,
  params: CacheParams,
  value: Responses[R],
): Responses[R] | undefined {
  if (Array.isArray(value)) return value;
  if ('illust' in value) {
    return isWorkSuppressed(value.illust.id) ? undefined : value;
  }
  if ('ugoira_metadata' in value) {
    return isWorkSuppressed(Number(params.id)) ? undefined : value;
  }
  if ('illusts' in value) {
    if (!denied.size) return value;
    const filtered = value.illusts.filter((item) => !isWorkSuppressed(item.id));
    return filtered.length === value.illusts.length
      ? value
      : ({ ...value, illusts: filtered } as Responses[R]);
  }
  if ('user_previews' in value) {
    if (!denied.size) return value;
    return {
      ...value,
      user_previews: value.user_previews.map((preview) => ({
        ...preview,
        illusts: preview.illusts.filter((item) => !isWorkSuppressed(item.id)),
      })),
    } as Responses[R];
  }
  return value;
}

export function canCacheResponse(
  route: Route,
  params: CacheParams,
  value: Payload | undefined,
  headers?: Headers,
): value is Payload {
  // A repeat search must pass the node's current risk and withdrawal checks.
  if (!value || route.includes('search')) return false;
  if (headers?.get('x-pixiviz-cache') === 'stale') return false;
  if (headers?.get('x-pixiviz-review') === 'local-only') return false;
  const cc = headers?.get('cache-control') || '';
  if (/\bno-(?:cache|store)\b/i.test(cc)) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== 'object' || value === null || 'error' in value) return false;
  if ('illust' in value) {
    return value.illust.id === Number(params.id) && !isWorkSuppressed(value.illust.id);
  }
  if ('ugoira_metadata' in value) {
    return value.ugoira_metadata.frames.length > 0 && !isWorkSuppressed(Number(params.id));
  }
  if ('user' in value) return value.user.id === Number(params.id);
  if ('illusts' in value) return value.illusts.some((item) => !isWorkSuppressed(item.id));
  if ('user_previews' in value) return value.user_previews.length > 0;
  return false;
}

function shouldPersistToIdb(route: Route, headers?: Headers): boolean {
  if (route.includes('search')) return false;
  const cc = headers?.get('cache-control') || '';
  if (/\bprivate\b/i.test(cc)) return false;
  return true;
}

function touchMemory(recordEntry: StoredResponse) {
  const memEntry: MemoryResponse = { ...recordEntry, validated: true };
  memory.delete(recordEntry.key);
  memory.set(recordEntry.key, memEntry);
  while (memory.size > MAX_MEMORY_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

function validateEntry<R extends Route>(
  route: R,
  params: CacheParams,
  entry: StoredResponse | MemoryResponse | undefined,
  maxAge: number,
  now: number,
): Responses[R] | undefined {
  if (!entry || entry.policy !== policyHash || entry.route !== route) return;
  if (!Number.isSafeInteger(entry.savedAt) || entry.savedAt > now) return;
  if (now - entry.savedAt >= maxAge) return;
  try {
    const restored =
      'validated' in entry && entry.validated
        ? (entry.data as Responses[R])
        : (restorePublic({ route, id: params.id }, entry.data) as Responses[R] | undefined);
    if (!restored) return;
    const clean = filterSuppressedPayload(route, params, restored);
    if (!clean) return;
    if (!Array.isArray(clean) && 'illusts' in clean && clean.illusts.length === 0) {
      return;
    }
    return clean;
  } catch {
    return;
  }
}

export function peekSwrApiCache<R extends Route>(
  route: R,
  params: CacheParams,
  now = Date.now(),
): { value: Responses[R]; stale: boolean } | undefined {
  if (!clientActive || route.includes('search')) return;
  const key = apiCacheKey(route, params);
  const mem = memory.get(key);
  if (!mem) return;
  const valid = validateEntry(route, params, mem, swrTtl(route, params), now);
  if (valid) {
    touchMemory(mem);
    return { value: valid, stale: now - mem.savedAt >= freshTtl(route, params) };
  }
  if (mem.policy !== policyHash || now - mem.savedAt >= OFFLINE_TTL) memory.delete(key);
  return;
}

export async function readSwrApiCache<R extends Route>(
  route: R,
  params: CacheParams,
  now = Date.now(),
): Promise<{ value: Responses[R]; stale: boolean } | undefined> {
  if (!clientActive || route.includes('search')) return;
  const fresh = freshTtl(route, params);
  const windowMs = swrTtl(route, params);
  const key = apiCacheKey(route, params);

  const mem = memory.get(key);
  if (mem) {
    const valid = validateEntry(route, params, mem, windowMs, now);
    if (valid) {
      touchMemory(mem);
      return { value: valid, stale: now - mem.savedAt >= fresh };
    }
    if (mem.policy !== policyHash || now - mem.savedAt >= OFFLINE_TTL) memory.delete(key);
  }

  const db = await getDb();
  if (!db) return;
  try {
    const stored = await db.get('responses', key);
    if (!stored) return;
    const valid = validateEntry(route, params, stored, windowMs, now);
    if (valid) {
      touchMemory(stored);
      return { value: valid, stale: now - stored.savedAt >= fresh };
    }
    let corrupted = stored.policy !== policyHash || now - stored.savedAt >= OFFLINE_TTL;
    if (!corrupted) {
      try {
        corrupted = !restorePublic({ route, id: params.id }, stored.data);
      } catch {
        corrupted = true;
      }
    }
    if (corrupted) await db.delete('responses', key);
  } catch {
    /* fall through to network on IDB read error */
  }
  return;
}

export async function readApiCache<R extends Route>(
  route: R,
  params: CacheParams,
  allowStale = false,
  now = Date.now(),
): Promise<Responses[R] | undefined> {
  if (!clientActive || route.includes('search')) return;
  const key = apiCacheKey(route, params);
  const maxAge = allowStale ? OFFLINE_TTL : freshTtl(route, params);

  const mem = memory.get(key);
  if (mem) {
    const valid = validateEntry(route, params, mem, maxAge, now);
    if (valid) {
      touchMemory(mem);
      return valid;
    }
    if (mem.policy !== policyHash || now - mem.savedAt >= OFFLINE_TTL) memory.delete(key);
  }

  const db = await getDb();
  if (!db) return;
  try {
    const stored = await db.get('responses', key);
    if (!stored) return;
    const valid = validateEntry(route, params, stored, maxAge, now);
    if (valid) {
      touchMemory(stored);
      return valid;
    }
    // Immediately purge invalid, tampered, policy-mismatched or >24h entries.
    let corrupted = stored.policy !== policyHash || now - stored.savedAt >= OFFLINE_TTL;
    if (!corrupted) {
      try {
        corrupted = !restorePublic({ route, id: params.id }, stored.data);
      } catch {
        corrupted = true;
      }
    }
    if (corrupted) await db.delete('responses', key);
  } catch {
    /* fall through to network on IDB read error */
  }
  return;
}

export async function writeApiCache<R extends Route>(
  route: R,
  params: CacheParams,
  value: Responses[R],
  headers?: Headers,
  now = Date.now(),
): Promise<void> {
  if (!canCacheResponse(route, params, value, headers)) return;
  const clean = filterSuppressedPayload(route, params, value);
  if (!clean || !canCacheResponse(route, params, clean, headers)) return;

  const key = apiCacheKey(route, params);
  const entry: StoredResponse = {
    key,
    policy: policyHash,
    route,
    data: clean,
    savedAt: now,
  };
  touchMemory(entry);

  if (!shouldPersistToIdb(route, headers)) return;
  const db = await getDb();
  if (!db) return;
  try {
    await db.put('responses', entry);
    schedulePrune(db, now);
  } catch {
    /* quota or private mode: keep L1 memory entry */
  }
}

function schedulePrune(db: IDBPDatabase<ApiCacheSchema>, now: number) {
  if (pruneQueued) return;
  pruneQueued = true;
  queueMicrotask(async () => {
    try {
      const count = await db.count('responses');
      if (count <= MAX_IDB_ENTRIES) return;
      let toDelete = count - MAX_IDB_ENTRIES;
      const cutoff = now - OFFLINE_TTL;
      const tx = db.transaction('responses', 'readwrite');
      let cursor = await tx.store.index('savedAt').openKeyCursor();
      while (cursor && (toDelete > 0 || cursor.key <= cutoff)) {
        await tx.store.delete(cursor.primaryKey);
        if (toDelete > 0) toDelete--;
        cursor = await cursor.continue();
      }
      await tx.done;
    } catch {
      /* ignore background prune errors */
    } finally {
      pruneQueued = false;
    }
  });
}

export async function resetApiCache(includeDenials = false): Promise<void> {
  memory.clear();
  if (includeDenials) {
    denied.clear();
    probed.clear();
    notifyListeners();
  }
  const db = await getDb();
  if (!db) return;
  try {
    await db.clear('responses');
    if (includeDenials) await db.clear('denied');
  } catch {
    /* ignore */
  }
}
