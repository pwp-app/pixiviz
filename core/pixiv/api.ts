import type { EdgeCache, WaitUntil } from '../edge';
import { checkEnumeration, checkRate, readOnly } from '../guard';
import { rememberResponse } from '../safety/media';
import { restorePublic } from './public';
import { policyHash } from '../safety/version';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { Failure, ProviderDenied, failure } from '../http';
import type { Artwork, Gallery, Payload } from '../contracts';
import { fetchApp } from './app';
import { hasPixivAuth } from './token';
import { parseQuery, type Query } from './query';
import { decisionPolicy, reviewSearch, screen, type DecisionEnv } from './decisions';
import { archivedDetail, archivedFeed, saveArtworks, type ArtworkEnv } from './artworks';
import { excludeWithdrawn, indexWorks, popular, recommend, searchArtists, withdraw } from './catalog';
import { reserveSnapshot, storage, type Archive, type StorageEnv } from './storage';
import type { Result } from './upstream';
import { fetchWeb } from './web';

export interface ApiEnv extends DecisionEnv, StorageEnv, ArtworkEnv {
  waitUntil?: WaitUntil;
  edge?: EdgeCache;
  PIXIV_MODE?: string;
  PUBLIC_NODE_REVISION?: string;
  SEARCH_DISABLED?: string;
  RECOMMENDATIONS?: string;
  publicSource?: { origin: string; read: (query: Query) => Promise<Result> };
}
type Entry = Pick<Result, 'data' | 'source'> & { created: number };
type MemoEntry = Entry & { bytes?: Uint8Array; json?: string };
const snapshotMemo = new Map<string, MemoEntry>();
const catalogMemo = new Map<string, { json: string; items: Artwork[]; expires: number }>();

function rememberSnapshot(key: string, entry: MemoEntry) {
  snapshotMemo.delete(key);
  snapshotMemo.set(key, entry);
  while (snapshotMemo.size > 64) {
    const oldest = snapshotMemo.keys().next().value;
    if (oldest === undefined) break;
    snapshotMemo.delete(oldest);
  }
}

function clonePayload<T extends Payload>(data: T): T {
  return structuredClone(data);
}

export function cacheKey(q: Query, mode: string) {
  const digest = createHash('sha256')
    .update(JSON.stringify([policyHash, mode, { ...q, local: undefined }]))
    .digest('hex');
  return 'public/v3/' + q.route + '/' + digest + '.json';
}

async function readCache(
  archive: Pick<Archive, 'get' | 'delete'> | undefined,
  key: string,
  q: Query,
): Promise<Entry | undefined> {
  if (!archive) return;
  try {
    const item = await archive.get(key);
    if (!item) {
      snapshotMemo.delete(key);
      return;
    }
    const now = Date.now();
    if (item.raw) {
      const hit = snapshotMemo.get(key);
      if (hit?.bytes && Buffer.compare(item.raw, hit.bytes) === 0) {
        if (now - hit.created >= 86400000) {
          snapshotMemo.delete(key);
          void archive.delete(key).catch(() => {});
          return;
        }
        snapshotMemo.delete(key);
        snapshotMemo.set(key, hit);
        return { data: clonePayload(hit.data), source: hit.source, created: hit.created };
      }
    }
    let cached: { created?: unknown; source?: unknown; data?: unknown };
    let json = '';
    let memoize = false;
    try {
      json = await item.text();
      if (!item.raw) {
        const hit = snapshotMemo.get(key);
        if (hit?.json === json) {
          if (now - hit.created >= 86400000) {
            snapshotMemo.delete(key);
            void archive.delete(key).catch(() => {});
            return;
          }
          snapshotMemo.delete(key);
          snapshotMemo.set(key, hit);
          return { data: clonePayload(hit.data), source: hit.source, created: hit.created };
        }
      }
      // A highly compressible gallery can still occupy megabytes once parsed.
      memoize =
        (item.raw ? item.raw.byteLength <= 65536 : json.length <= 131072) &&
        Buffer.byteLength(json) <= 128 * 1024;
      cached = JSON.parse(json);
    } catch {
      snapshotMemo.delete(key);
      if (item.raw) void archive.delete(key).catch(() => {});
      return;
    }
    if (
      !cached ||
      typeof cached.created !== 'number' ||
      !Number.isSafeInteger(cached.created) ||
      cached.created > now ||
      now - cached.created >= 86400000 ||
      (cached.source !== 'web' && cached.source !== 'app' && cached.source !== 'node')
    ) {
      snapshotMemo.delete(key);
      void archive.delete(key).catch(() => {});
      return;
    }
    let data: Payload | undefined;
    try {
      data = restorePublic(q, cached.data);
    } catch {
      snapshotMemo.delete(key);
      void archive.delete(key).catch(() => {});
      return;
    }
    if (!data) {
      snapshotMemo.delete(key);
      void archive.delete(key).catch(() => {});
      return;
    }
    if (memoize) {
      rememberSnapshot(key, {
        bytes: item.raw,
        json: item.raw ? undefined : json,
        data: clonePayload(data),
        source: cached.source,
        created: cached.created,
      });
    }
    return { data, source: cached.source, created: cached.created };
  } catch {
    /* a cache failure must not disable the upstream provider */
  }
}

async function resolve(q: Query, env: ApiEnv, mode: string) {
  if (env.publicSource) return env.publicSource.read(q);
  if (mode === 'web') return fetchWeb(q, env);
  try {
    return await fetchApp(q, env);
  } catch (cause) {
    const error = failure(cause);
    // A different provider must never circumvent denial, deletion or throttling.
    if (mode === 'app' || error.status < 500 || q.route === 'user/search') throw error;
    return fetchWeb(q, env);
  }
}

function ttl(q: Query) {
  if (q.route === 'illust/rank') return q.date ? 43200 : 1800;
  if (q.route.endsWith('/search')) return 300;
  return 1800;
}

function response(entry: { data: Payload; source: string }, cache: string, local: Artwork[] = []) {
  let { data, source } = entry;
  if (local.length && !Array.isArray(data) && 'illusts' in data) {
    const seen = new Set(local.map((item) => item.id));
    data = { ...data, illusts: [...local, ...data.illusts.filter((item) => !seen.has(item.id))] };
    source = 'catalog+' + source;
  }
  return Response.json(data, {
    headers: {
      'cache-control':
        cache === 'stale'
          ? 'no-cache'
          : cache === 'write-failed' || cache === 'off'
            ? 'no-store'
            : 'public, max-age=60, s-maxage=180',
      'x-pixiviz-source': source,
      'x-pixiviz-cache': cache,
    },
  });
}

export function activePolicy(env: ApiEnv) {
  if (env.publicSource) {
    const revision = env.PUBLIC_NODE_REVISION;
    if (revision !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(revision))
      throw new Failure(503, 'invalid_node_revision');
    // A node may change providers or moderation rules without changing origin.
    const prefix = revision ? '/6/node/' + revision + '/' : '/5/node/';
    return {
      effective: 'node',
      policy: policyHash + prefix + env.publicSource.origin + '/' + decisionPolicy(env),
    };
  }
  const mode = env.PIXIV_MODE || 'auto';
  if (!['app', 'auto', 'web'].includes(mode)) throw new Failure(503, 'invalid_provider');
  const authorized = mode !== 'web' && hasPixivAuth(env);
  const effective = mode === 'auto' && !authorized ? 'web' : mode;
  return { effective, policy: policyHash + '/4/' + effective + '/' + decisionPolicy(env) };
}

// Only cache the public, policy-scoped inputs to the response. CORS, local
// merging, the current withdrawal list and search review stay per request.
async function localWorks(
  db: NonNullable<ApiEnv['DB']>,
  policy: string,
  q: Query,
  key: string,
  edge: EdgeCache,
) {
  const id = Number(q.id);
  const slot = 'catalog/' + key;
  const hit = await edge?.get(slot);
  if (hit) {
    try {
      const json = await hit.text();
      const memo = catalogMemo.get(slot);
      if (memo && memo.json === json && memo.expires > Date.now()) {
        const data: Gallery = { illusts: structuredClone(memo.items), has_more: true };
        await excludeWithdrawn(db, data, id);
        if (data.illusts.length >= 12) return data.illusts;
      } else {
        const data = restorePublic(q, JSON.parse(json));
        if (data && 'illusts' in data) {
          if (json.length <= 131072) {
            catalogMemo.delete(slot);
            catalogMemo.set(slot, {
              json,
              items: structuredClone(data.illusts),
              expires: Date.now() + 60000,
            });
            while (catalogMemo.size > 32) {
              const oldest = catalogMemo.keys().next().value;
              if (oldest === undefined) break;
              catalogMemo.delete(oldest);
            }
          }
          await excludeWithdrawn(db, data, id);
          if (data.illusts.length >= 12) return data.illusts;
        }
      }
    } catch (error) {
      if (error instanceof Failure && error.code === 'filtered') throw error;
    }
  }
  const items = await recommend(db, policy, id).catch(() => []);
  if (items.length >= 12) {
    const json = JSON.stringify({ illusts: items, has_more: true });
    edge?.put(slot, json, 60);
    if (json.length <= 131072) {
      catalogMemo.delete(slot);
      catalogMemo.set(slot, { json, items: structuredClone(items), expires: Date.now() + 60000 });
    }
  }
  return items;
}

// A fallback is deliberately stale. It must not warm snapshots, grant media
// access or imply that the upstream has another page of results.
async function backupResponse(
  env: ApiEnv,
  db: NonNullable<ApiEnv['DB']>,
  policy: string,
  q: Query,
  local: Artwork[],
) {
  if (q.route === 'illust/detail') {
    const hit = await archivedDetail(env, policy, Number(q.id), 86400);
    if (hit) {
      await excludeWithdrawn(db, hit.data);
      return response(hit, 'stale');
    }
    return;
  }
  if (q.route !== 'illust/rank' && q.route !== 'illust/related') return;
  const subject = q.route === 'illust/related' ? Number(q.id) : undefined;
  const backup = await archivedFeed(env, policy, q).catch(() => undefined);
  if (backup) {
    await excludeWithdrawn(db, backup, subject);
    if (backup.illusts.length) return response({ data: backup, source: 'archive' }, 'stale');
  }
  if (env.RECOMMENDATIONS === 'off' || q.page !== 1 || (!subject && (q.mode !== 'day' || q.date))) return;
  const illusts = subject
    ? q.local
      ? local
      : await recommend(db, policy, subject)
    : await popular(db, policy);
  const data: Gallery = { illusts, has_more: false, local_only: true };
  await excludeWithdrawn(db, data, subject);
  if (data.illusts.length) return response({ data, source: 'catalog' }, 'stale');
}

export async function query(q: Query, env: ApiEnv, client = '') {
  if (env.SEARCH_DISABLED === '1' && q.route.includes('search')) throw new Failure(503, 'search_disabled');
  const { mandatory, elevated } = await reviewSearch(env, q.word, client, q.route === 'search/suggestions');
  const { effective, policy } = activePolicy(env);
  const key = cacheKey(q, policy);
  // The node applies risk-based checks before its own cache. Do not let a
  // Worker snapshot (including a stale one) short-circuit those checks.
  const ephemeral = elevated || (!!env.publicSource && !!q.word) || q.route === 'search/suggestions';
  const archive = ephemeral ? undefined : storage(env);
  const db = env.DB;
  const edge = archive && !q.word ? env.edge : undefined;
  const edgeKey = (env.API_STORAGE || 'd1') + '/' + key;
  const catalog = env.RECOMMENDATIONS !== 'off' && env.API_STORAGE !== 'off' && db;
  const names = catalog && q.route === 'user/search' && !/^[1-9]\d{0,14}$/.test(q.word);
  const byName = async () =>
    response({ data: await searchArtists(db!, policy, q.word, q.page), source: 'catalog' }, 'hit');
  if (names && effective === 'web') return byName();
  const subject = q.route === 'ugoira/meta' || q.route === 'illust/related' ? Number(q.id) : undefined;
  const local =
    q.local && catalog && q.route === 'illust/related' && q.page === 1
      ? await localWorks(catalog, policy, q, key, edge)
      : [];
  if (local.length >= 12)
    return response({ source: 'catalog', data: { illusts: local, has_more: true, local_only: true } }, 'hit');

  let cached = await readCache(edge, edgeKey, q);
  const edgeHit = !!cached && Date.now() - cached.created < ttl(q) * 1000;
  if (!edgeHit) cached = await readCache(archive, key, q);
  if (cached && db) {
    try {
      await excludeWithdrawn(db, cached.data, subject);
    } catch (error) {
      if (error instanceof Failure) throw error;
      cached = undefined; // never serve old data when withdrawals can't be checked
    }
  }
  if (!cached && db && env.ARTWORKS && q.route === 'illust/detail') {
    const hit = await archivedDetail(env, policy, Number(q.id), ttl(q)).catch(() => undefined);
    if (hit) {
      try {
        await excludeWithdrawn(db, hit.data);
        return response(hit, 'hit');
      } catch (error) {
        if (error instanceof Failure) throw error;
      }
    }
  }
  const age = cached ? (Date.now() - cached.created) / 1000 : Infinity;
  if (cached && age < ttl(q)) {
    if (age < 300) rememberResponse(cached.data, cached.created);
    const hit = response(cached, 'hit', local);
    if (edgeHit) hit.headers.set('x-pixiviz-edge', 'hit');
    else if (edge) {
      const json = JSON.stringify(cached);
      edge.put(edgeKey, json, ttl(q) - age);
      if (json.length <= 131072 && Buffer.byteLength(json) <= 128 * 1024) {
        rememberSnapshot(edgeKey, {
          json,
          data: clonePayload(cached.data),
          source: cached.source,
          created: cached.created,
        });
      }
    }
    return hit;
  }
  let stage: 'upstream' | 'review' | 'approved' = 'upstream';
  try {
    const result = await resolve(q, env, effective);
    stage = 'review';
    // Independent upstream denials must survive a decision-service outage.
    // Do this first so an old ranking cannot revive a newly restricted ID.
    const localRejections = result.rejected?.length || 0;
    if (localRejections) await withdraw(db, result.rejected!);
    await screen(result, env);
    const decisions = result.rejected?.slice(localRejections);
    if (decisions?.length) await withdraw(db, decisions);
    if (mandatory && result.localReviewOnly) throw new Failure(503, 'moderation_budget');
    stage = 'approved';
    if (db) {
      try {
        await excludeWithdrawn(db, result.data, subject);
      } catch (error) {
        if (error instanceof Failure) throw error;
        if (q.word || result.localReviewOnly) throw new Failure(503, 'moderation_unavailable');
        // Live data has independently passed the active policy, but we cannot
        // validate old local candidates or admit a new snapshot in this case.
        return response(result, 'write-failed');
      }
    }
    // A successful local review can serve this request only. Never authorize
    // later media reads or populate enhanced snapshots and recommendation cards.
    if (result.localReviewOnly) {
      const live = response(result, 'off');
      live.headers.set('cache-control', 'no-store');
      live.headers.set('x-pixiviz-review', 'local-only');
      return live;
    }
    // A node can return a filtered-empty page without disclosing the rejected
    // IDs. Never turn it, a local fallback or a risk check into durable state.
    const data = result.data;
    if (
      ephemeral ||
      ('local_only' in data && data.local_only) ||
      ('illusts' in data && !data.illusts.length) ||
      ('user_previews' in data && !data.user_previews.length)
    )
      return response(result, 'off');
    rememberResponse(result.data);
    const entry: Entry = { data: result.data, source: result.source, created: Date.now() };
    // Only live, fully reviewed public works enter the long-lived store.
    // There is no per-ID upstream expansion. A storage outage cannot break
    // a live API response or consume the short-lived snapshot budget.
    if (!q.word && env.ARTWORKS && db && env.API_STORAGE !== 'off') {
      const task = saveArtworks(env, q, policy, result.data).catch(() => {
        console.warn('Artwork archive write failed');
      });
      if (env.waitUntil) env.waitUntil(task);
      else await task;
    }
    const fresh = local.filter((item) => !result.rejected?.includes(item.id));
    if (archive) {
      try {
        const json = JSON.stringify(entry);
        // R2 stores the raw JSON. Bound growth between lifecycle sweeps too.
        if (env.API_STORAGE === 'r2' && Buffer.byteLength(json) > 512 * 1024)
          return response(entry, 'write-failed');
        const admitted = await reserveSnapshot(env);
        if (admitted) {
          await Promise.all([
            archive.put(key, json, { httpMetadata: { contentType: 'application/json' } }),
            catalog ? indexWorks(catalog, policy, result.data) : undefined,
          ]);
        }
        edge?.put(edgeKey, json, ttl(q));
        if (edge && json.length <= 131072 && Buffer.byteLength(json) <= 128 * 1024) {
          rememberSnapshot(edgeKey, {
            json,
            data: clonePayload(entry.data),
            source: entry.source,
            created: entry.created,
          });
        }
        if (!admitted) return response(entry, 'budget', fresh);
      } catch {
        return response(entry, 'write-failed');
      }
    }
    return response(entry, archive ? 'miss' : 'off', fresh);
  } catch (cause) {
    const error = failure(cause);
    // An existing withdrawal should expire on its original schedule. A
    // gateway challenge must not erase a snapshot or extend a withdrawal.
    if (
      stage !== 'approved' &&
      !(error instanceof ProviderDenied) &&
      (error.status === 403 || error.status === 404)
    ) {
      if (q.id && (q.route === 'illust/detail' || (q.route === 'ugoira/meta' && error.code === 'filtered'))) {
        await withdraw(db, [Number(q.id)]).catch(() => {});
      }
      if (cached) await archive?.delete(key).catch(() => {});
      await edge?.delete(edgeKey);
    }
    if (
      stage === 'upstream' &&
      !mandatory &&
      !(q.word && error.status === 429) &&
      ((!env.publicSource && !q.word) ||
        !/^(?:authorization_|moderation_|search_disabled|rate_limited)/.test(error.code)) &&
      (error.status >= 500 || error.status === 429)
    ) {
      if (cached) return response(cached, 'stale', local);
      if (
        db &&
        env.API_STORAGE !== 'off' &&
        !/^(?:authorization_|moderation_|search_disabled|filtered)/.test(error.code)
      ) {
        const fallback = await backupResponse(env, db, policy, q, local).catch((cause) => {
          if (cause instanceof Failure && cause.code === 'filtered') throw cause;
          // A failed archive lookup must preserve the upstream error.
        });
        if (fallback) return fallback;
      }
      if (names && effective === 'auto' && error.status >= 500 && !error.code.startsWith('moderation_'))
        return byName();
    }
    throw error;
  }
}

export async function api(request: Request, env: ApiEnv = {}, client = '') {
  const response = await readOnly(
    request,
    { ...env, client },
    async (url, { trusted }) => {
      if (url.pathname === '/v1/ping') {
        if (!trusted) checkRate('health', client, 120);
        return Response.json({ pong: 1 }, { headers: { 'cache-control': 'no-store' } });
      }
      const parsed = parseQuery(url);
      if (!trusted) {
        checkRate('api', client, 120);
        if (parsed.route === 'illust/search' || parsed.route === 'user/search') {
          checkRate('api-search', client, 30);
        } else if (parsed.route === 'search/suggestions') {
          checkRate('api-suggest', client, 60);
        } else if (parsed.id && parsed.route !== 'illust/related') {
          checkEnumeration('api-enum', client, Number(parsed.id), 60);
        }
      }
      return query(parsed, env, client);
    },
    (url) => (url.pathname === '/v1/ping' ? 'health' : 'api'),
  );
  const path = new URL(request.url).pathname;
  const search =
    path === '/v1/illust/search' || path === '/v1/user/search' || path === '/v1/search/suggestions';
  if (search) response.headers.set('cache-control', 'private, no-store');
  if (search || path === '/v1/illust/detail' || path === '/v1/user/detail')
    response.headers.set('x-robots-tag', 'noindex');
  return response;
}
