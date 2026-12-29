import { rememberResponse } from '../safety/media';
import { restorePublic } from './public';
import { policyHash } from '../safety/version';
import { createHash } from 'node:crypto';
import { Failure, ProviderDenied, failure, readOnly } from '../http';
import type { Artwork, Gallery, Payload } from '../contracts';
import { fetchApp } from './app';
import { hasPixivAuth } from './token';
import { parseQuery, type Query } from './query';
import { decisionPolicy, reviewSearch, screen, type DecisionEnv } from './decisions';
import { excludeWithdrawn, indexWorks, recommend, searchArtists, withdraw } from './catalog';
import { storage, type Archive, type StorageEnv } from './storage';
import type { Result } from './upstream';
import { fetchWeb } from './web';

export interface ApiEnv extends DecisionEnv, StorageEnv {
  PIXIV_MODE?: string;
  PUBLIC_NODE_REVISION?: string;
  SEARCH_DISABLED?: string;
  RECOMMENDATIONS?: string;
  publicSource?: { origin: string; read: (query: Query) => Promise<Result> };
}
type Entry = Pick<Result, 'data' | 'source'> & { created: number };

export function cacheKey(q: Query, mode: string) {
  const digest = createHash('sha256')
    .update(JSON.stringify([policyHash, mode, { ...q, local: undefined }]))
    .digest('hex');
  return 'public/v3/' + q.route + '/' + digest + '.json';
}

async function readCache(archive: Archive | undefined, key: string, q: Query): Promise<Entry | undefined> {
  try {
    const item = await archive?.get(key);
    if (!item) return;
    const cached = JSON.parse(await item.text());
    if (
      !cached ||
      !Number.isSafeInteger(cached.created) ||
      cached.created > Date.now() ||
      Date.now() - cached.created >= 86400000 ||
      !['web', 'app', 'node'].includes(cached.source)
    )
      return;
    const data = restorePublic(q, cached.data);
    if (data) return { data, source: cached.source, created: cached.created };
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
  if (q.route === 'search/suggestions') return 3600;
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
      'cache-control': cache === 'stale' ? 'no-cache' : 'public, max-age=60, s-maxage=180',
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

export async function query(q: Query, env: ApiEnv, client = '') {
  if (env.SEARCH_DISABLED === '1' && q.route.includes('search')) throw new Failure(503, 'search_disabled');
  await reviewSearch(env, q.word, client, q.route === 'search/suggestions');
  const { effective, policy } = activePolicy(env);
  const key = cacheKey(q, policy);
  // The node applies risk-based checks before its own cache. Do not let a
  // Worker snapshot (including a stale one) short-circuit those checks.
  const archive = env.publicSource && q.word ? undefined : storage(env);
  const db = env.DB;
  const catalog = env.RECOMMENDATIONS !== 'off' && env.API_STORAGE !== 'off' && db;
  const names = catalog && q.route === 'user/search' && !/^[1-9]\d{0,14}$/.test(q.word);
  const byName = async () =>
    response({ data: await searchArtists(db!, policy, q.word, q.page), source: 'catalog' }, 'hit');
  if (names && effective === 'web') return byName();
  const subject = q.route === 'ugoira/meta' || q.route === 'illust/related' ? Number(q.id) : undefined;
  const local =
    q.local && catalog && q.route === 'illust/related' && q.page === 1
      ? await recommend(catalog, policy, Number(q.id)).catch(() => [])
      : [];
  const recommendations = (more: boolean) =>
    response(
      {
        source: 'catalog',
        data: { illusts: local, has_more: more, local_only: true } satisfies Gallery,
      },
      'hit',
    );
  if (local.length >= 12) return recommendations(true);

  let cached = await readCache(archive, key, q);
  if (cached && db) {
    try {
      await excludeWithdrawn(db, cached.data, subject);
    } catch (error) {
      if (error instanceof Failure) throw error;
      cached = undefined; // never serve old data when withdrawals can't be checked
    }
  }
  const age = cached ? (Date.now() - cached.created) / 1000 : Infinity;
  if (cached && age < ttl(q)) {
    if (age < 300) rememberResponse(cached.data, cached.created);
    return response(cached, 'hit', local);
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
    stage = 'approved';
    if (db) {
      try {
        await excludeWithdrawn(db, result.data, subject);
      } catch (error) {
        if (error instanceof Failure) throw error;
        if (result.localReviewOnly) throw new Failure(503, 'moderation_unavailable');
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
    rememberResponse(result.data);
    const entry: Entry = { data: result.data, source: result.source, created: Date.now() };
    if (archive) {
      try {
        await Promise.all([
          archive.put(key, JSON.stringify(entry), { httpMetadata: { contentType: 'application/json' } }),
          catalog ? indexWorks(catalog, policy, result.data) : undefined,
        ]);
      } catch {
        return response(entry, 'write-failed');
      }
    }
    const fresh = local.filter((item) => !result.rejected?.includes(item.id));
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
    }
    if (
      stage === 'upstream' &&
      (!env.publicSource ||
        !/^(?:authorization_|moderation_|search_disabled|rate_limited)/.test(error.code)) &&
      (error.status >= 500 || error.status === 429)
    ) {
      if (cached) return response(cached, 'stale', local);
      if (local.length) return recommendations(false);
      if (names && effective === 'auto' && error.status >= 500 && !error.code.startsWith('moderation_'))
        return byName();
    }
    throw error;
  }
}

export function api(request: Request, env: ApiEnv = {}, client = '') {
  return readOnly(request, env, async (url) => {
    if (url.pathname === '/v1/ping') return Response.json({ pong: 1 });
    const parsed = parseQuery(url);
    const result = await query(parsed, env, client);
    if (parsed.word) result.headers.set('cache-control', 'private, no-store');
    return result;
  });
}
