import { browser } from '$app/env';
import { Failure, limitedText } from '#core/http.ts';
import { restorePublic } from '#core/pixiv/public.ts';
import { prepareFilter } from './client/safety';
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
      await prepareFilter(request);
    } catch {
      return { value: null, error: 'moderation_unavailable' };
    }
  }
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
      const response = await request(origin + path, {
        credentials: 'omit',
        // Workers default to follow/manual. Reject redirects explicitly on both runtimes.
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = response.status;
      if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
        void response.body?.cancel();
        return { value: null, error: 'invalid_upstream' };
      }
      // External nodes are independent deployments. Treat their JSON like a
      // stored snapshot and re-apply the current policy before rendering it.
      const body =
        browser && origin ? JSON.parse(await limitedText(response, 8 * 1024 * 1024)) : await response.json();
      if (response.ok) {
        const value = restorePublic({ route, id: params.id }, body);
        if (value) return { value: value as Responses[R], error: null };
      }
      reason = String(body?.error || 'invalid_upstream');
      if (terminal(status, reason)) break;
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof Failure && err.status === 403) return { value: null, error: err.code };
      // A denial may be empty or HTML. Parsing it must never enable failover.
      if (terminal(status)) return { value: null, error: status === 429 ? 'rate_limited' : 'unavailable' };
      if (err instanceof Error && err.name === 'TimeoutError') reason = 'timeout';
      if (browser && !navigator.onLine) reason = 'offline';
    }
    if (browser && navigator.onLine) healthChecks?.failed('api', origin);
  }
  return { value: null, error: reason };
}
