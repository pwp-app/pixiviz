import { isDownloadPath } from '#core/images.ts';
import { Failure, ProviderDenied } from '#core/http.ts';
import { identifyNodeRequest } from '#core/node-headers.ts';
import type { ApiEnv } from '#core/pixiv/api.ts';
import type { Query } from '#core/pixiv/query.ts';
import type { Site } from '../directory';
import { readNodePayload } from './node-response';

// Rebuild a public URL from validated fields. Never pass the incoming URL,
// headers, cookies, API credentials or client address through to a node.
function endpoint(origin: string, q: Query) {
  const url = new URL('/v1/' + q.route, origin);
  const params = url.searchParams;
  if (q.id) params.set('id', q.id);
  if (q.word) params.set(q.route === 'illust/search' ? 'word' : 'keyword', q.word);
  if (q.route === 'illust/search') params.set('target', q.target);
  if (q.route === 'illust/rank') params.set('mode', q.mode);
  if (q.date) params.set('date', q.date);
  if (q.page > 1) params.set('page', String(q.page));
  // Local recommendations belong to this deployment's catalog.
  return url;
}

async function load(url: URL, site: string, secret?: string) {
  const headers = new Headers({ Accept: 'application/json' });
  identifyNodeRequest(headers, site, url, secret);
  const response = await fetch(url, {
    headers,
    credentials: 'omit',
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  const cors = response.headers.get('access-control-allow-origin');
  if (response.ok && cors !== site && cors !== '*') {
    void response.body?.cancel();
    throw new ProviderDenied();
  }
  if (response.ok && response.headers.get('x-pixiviz-cache') === 'stale') {
    void response.body?.cancel();
    throw new Failure(503, 'upstream_unavailable');
  }
  try {
    return {
      data: await readNodePayload(url, response),
      localReviewOnly: response.headers.get('x-pixiviz-review') === 'local-only',
    };
  } catch (error) {
    // An unrelated gateway refusal must not withdraw a work from the catalog.
    if (error instanceof Failure && error.status === 403 && error.code !== 'filtered')
      throw new ProviderDenied();
    throw error;
  }
}

// A directory alone cannot configure server-side fetch destinations. The
// operator must pin the same HTTPS origin in the Worker at deployment time.
export function publicSource(
  pin: string | undefined,
  site: Site | undefined,
  request: URL,
  secret?: string,
): ApiEnv['publicSource'] {
  if (!pin || !site || site.expiresAt <= Date.now() || site.settings.maintenance) return;
  const url = URL.parse(pin);
  if (!url || url.protocol !== 'https:' || url.origin !== pin || pin === request.origin) return;
  if (!site.services.api?.includes(pin)) return;
  if (request.pathname.startsWith('/image/')) {
    const service = isDownloadPath(request.pathname) ? 'downloads' : 'images';
    if (!site.services[service]?.includes(pin)) return;
  }
  return {
    origin: pin,
    async read(q) {
      const url = endpoint(pin, q);
      if (q.route === 'ugoira/meta') {
        const detail = await load(new URL('/v1/illust/detail?id=' + q.id, pin), request.origin, secret);
        if (!('illust' in detail.data) || detail.data.illust.type !== 'ugoira')
          throw new Failure(403, 'filtered');
        const animation = await load(url, request.origin, secret);
        return {
          data: animation.data,
          subject: detail.data.illust,
          source: 'node',
          localReviewOnly: detail.localReviewOnly || animation.localReviewOnly,
        };
      }
      return { ...(await load(url, request.origin, secret)), source: 'node' };
    },
  };
}
