import { browser } from '$app/env';
import { Failure, isInternalResponse, limitedText } from '#core/http.ts';
import { restorePublic } from '#core/pixiv/public.ts';
import { incompleteSearchReview } from '#core/pixiv/query.ts';
import { BLOCK, LEGACY, REVIEW, classify, ready, searchTerm } from '#core/safety/filter.ts';
import { prepareFilter } from './client/safety';
import {
  apiCacheKey,
  filterSuppressedPayload,
  peekSwrApiCache,
  readApiCache,
  readSwrApiCache,
  suppressWork,
  writeApiCache,
} from './client/api-cache';
import { healthChecks, nodes, terminal } from './client/nodes';
export { nodes } from './client/nodes';
import type { Responses, Route } from '#core/contracts.ts';
import type { Site } from './directory';

export type Params = Record<string, string | number>;
export type Result<T> = { value: T; error: null } | { value: null; error: string };
export type Service = 'api' | 'images' | 'downloads';
export type Preferences = Record<Service, string>;
export const automatic = (): Preferences => ({ api: '', images: '', downloads: '' });
let live: Site | undefined;
let preferences = automatic();
const inFlight = new Map<string, Promise<Result<Responses[Route]>>>();

// Only publish overrides on the client. Server requests must never share state.
export function publish(directory: Site, choices: Preferences) {
  if (!browser) return;
  live = directory;
  preferences = choices;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  void healthChecks?.refresh(
    directory,
    choices,
    !document.hidden && navigator.onLine && !connection?.saveData,
  );
}

async function fetchFromNodes<R extends Route>(
  request: typeof fetch,
  site: Site,
  route: R,
  params: Params,
  signal?: AbortSignal,
  background = false,
): Promise<Result<Responses[R]>> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== '') search.set(key, String(value));
  const path = '/v1/' + route + '?' + search;
  let reason = 'unavailable';
  // The offline shell takes over navigations after 16s. Reserve time for
  // rendering and the same-origin fallback even when multiple nodes are down.
  const started = Date.now();
  for (const origin of new Set([...nodes(site, 'api', preferences.api), ''])) {
    signal?.throwIfAborted();
    let status = 0;
    try {
      const budget = origin ? 8500 : browser ? 18000 : 12500;
      const remaining = browser ? budget : budget - (Date.now() - started);
      if (remaining <= 0) {
        reason = 'timeout';
        continue;
      }
      const timeout = AbortSignal.timeout(remaining);
      const init: RequestInit & { priority?: 'low' } = {
        credentials: 'omit',
        ...(origin ? {} : { headers: { 'x-pixiviz': '1' } }),
        ...(route.includes('search') ? { cache: 'no-store' } : {}),
        // Workers default to follow/manual. Reject redirects explicitly on both runtimes.
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      };
      if (background) init.priority = 'low';
      const response = await request(origin + path, init);
      status = response.status;
      if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
        void response.body?.cancel();
        return { value: null, error: 'invalid_upstream' };
      }
      if (
        response.ok &&
        browser &&
        incompleteSearchReview(search.get('word') || search.get('keyword') || '', response.headers)
      ) {
        void response.body?.cancel();
        return { value: null, error: 'moderation_unavailable' };
      }
      // External nodes are independent deployments. Treat their JSON like a
      // stored snapshot and re-apply the current policy before rendering it.
      // During SSR, handleFetch stamps responses already validated in this isolate.
      const body =
        browser && origin ? JSON.parse(await limitedText(response, 8 * 1024 * 1024)) : await response.json();
      if (response.ok && !body?.error) {
        const value = (
          !browser && isInternalResponse(response) ? body : restorePublic({ route, id: params.id }, body)
        ) as Responses[R] | undefined;
        if (value) {
          if (browser) {
            void writeApiCache(route, params, value, response.headers);
            const filtered = filterSuppressedPayload(route, params, value);
            if (!filtered) return { value: null, error: 'filtered' };
            return { value: filtered, error: null };
          }
          return { value, error: null };
        }
      }
      reason = String(body?.error || 'invalid_upstream');
      if (
        browser &&
        (route === 'illust/detail' || route === 'ugoira/meta') &&
        (reason === 'filtered' || reason === 'not_found')
      ) {
        suppressWork(Number(params.id));
      }
      if (terminal(status, reason)) return { value: null, error: reason };
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof Failure && err.status === 403) {
        if (browser && (route === 'illust/detail' || route === 'ugoira/meta') && err.code === 'filtered') {
          suppressWork(Number(params.id));
        }
        return { value: null, error: err.code };
      }
      // A denial may be empty or HTML. Parsing it must never enable failover.
      if (terminal(status)) return { value: null, error: status === 429 ? 'rate_limited' : 'unavailable' };
      if (err instanceof Error && err.name === 'TimeoutError') reason = 'timeout';
      if (browser && !navigator.onLine) reason = 'offline';
    }
    if (browser && navigator.onLine) healthChecks?.failed('api', origin);
  }
  if (browser && !background && !route.includes('search')) {
    const fallback = await readApiCache(route, params, true);
    if (fallback) return { value: fallback, error: null };
  }
  return { value: null, error: reason };
}

function runCoalesced<R extends Route>(
  key: string,
  task: () => Promise<Result<Responses[R]>>,
): Promise<Result<Responses[R]>> {
  const existing = inFlight.get(key) as Promise<Result<Responses[R]>> | undefined;
  if (existing) return existing;
  const pending = task().finally(() => {
    if (inFlight.get(key) === pending) inFlight.delete(key);
  });
  inFlight.set(key, pending as Promise<Result<Responses[Route]>>);
  return pending;
}

export function peekCall<R extends Route>(
  initial: Site,
  route: R,
  params: Params,
): Result<Responses[R]> | undefined {
  if (!browser || route.includes('search')) return;
  const site = live && live.expiresAt > Date.now() && live.revision >= initial.revision ? live : initial;
  if (site.settings.maintenance) return { value: null, error: 'unavailable' };
  if (!ready()) return;
  const cached = peekSwrApiCache(route, params);
  if (!cached) return;
  const flightKey = site.revision + '\0' + preferences.api + '\0' + apiCacheKey(route, params);
  if (cached.stale && navigator.onLine && !inFlight.has(flightKey)) {
    void runCoalesced(flightKey, () =>
      fetchFromNodes(globalThis.fetch, site, route, params, undefined, true),
    ).catch(() => {});
  }
  return { value: cached.value, error: null };
}

export async function call<R extends Route>(
  request: typeof fetch,
  initial: Site,
  route: R,
  params: Params,
  signal?: AbortSignal,
): Promise<Result<Responses[R]>> {
  const site = live && live.expiresAt > Date.now() && live.revision >= initial.revision ? live : initial;
  if (site.settings.maintenance || (route.includes('search') && !site.settings.search)) {
    return { value: null, error: site.settings.maintenance ? 'unavailable' : 'search_disabled' };
  }
  if (browser) {
    try {
      await prepareFilter();
    } catch {
      return { value: null, error: 'moderation_unavailable' };
    }
  }
  if (route.includes('search')) {
    // Screen deep links and typed queries before sending them to any node.
    // Submitted review terms still go through the server's mandatory check.
    const field = route === 'illust/search' ? 'word' : 'keyword';
    const word = searchTerm(String(params[field] ?? ''));
    if (!word) return { value: null, error: 'invalid_parameters' };
    if (!ready()) return { value: null, error: 'moderation_unavailable' };
    const flags = classify(word);
    if (flags & (BLOCK | LEGACY) || (route === 'search/suggestions' && flags & REVIEW))
      return { value: null, error: 'filtered' };
    return fetchFromNodes(request, site, route, { ...params, [field]: word }, signal);
  }
  if (browser) {
    const flightKey = site.revision + '\0' + preferences.api + '\0' + apiCacheKey(route, params);
    const cached = await readSwrApiCache(route, params);
    if (cached) {
      if (cached.stale && navigator.onLine && !inFlight.has(flightKey)) {
        void runCoalesced(flightKey, () =>
          fetchFromNodes(globalThis.fetch, site, route, params, undefined, true),
        ).catch(() => {});
      }
      return { value: cached.value, error: null };
    }
    if (!signal) {
      return runCoalesced(flightKey, () => fetchFromNodes(request, site, route, params));
    }
  }
  return fetchFromNodes(request, site, route, params, signal);
}
