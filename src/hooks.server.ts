import type { Handle, HandleFetch } from '@sveltejs/kit/hooks';
import '#core/safety/worker.ts';
import { waitUntil } from 'cloudflare:workers';
import { version } from '$app/env';
import {
  checkEnumeration,
  checkRate,
  hasInternalHeader,
  isInternalRequest,
  markInternalRequest,
  rejectAutomatedRequest,
  verifyProbeRequest,
} from '#core/guard.ts';
import { Failure, markInternalResponse, problem } from '#core/http.ts';
import { identifyNodeRequest } from '#core/node-headers.ts';
import type { ShellInfo } from '#lib/directory.ts';
import { isSearchPage, robotsDirective } from '#lib/links.ts';
import { bindings } from '#lib/server/bindings.ts';
import { coverResponse } from '#lib/server/cover-response.ts';
import { getBoot, recoveryEndpoint, withRequestBoot } from '#lib/server/directory.ts';
import { nodeResponse } from '#lib/server/node-response.ts';

export const handleFetch: HandleFetch = async ({ event, request, fetch }) => {
  const url = new URL(request.url);
  const sameOrigin = url.origin === event.url.origin;
  if (sameOrigin) {
    markInternalRequest(request.headers);
    if (url.pathname === '/boot') {
      request.headers.set('user-agent', event.request.headers.get('user-agent') || '');
    }
  }
  const remote = !sameOrigin && /^\/v1\/(?:illust|user|ugoira|search)\//.test(url.pathname);
  if (remote) {
    identifyNodeRequest(request.headers, event.url.origin, url, bindings.NODE_AUTH_SECRET);
  }
  const pending = fetch(request);
  const response = remote ? nodeResponse(url, pending, event.url.origin) : pending;
  const verifiedApi = remote || (sameOrigin && url.pathname.startsWith('/v1/'));
  if (event.route.id === '/' && url.pathname === '/v1/illust/related') {
    const covered = await coverResponse(response, waitUntil);
    return verifiedApi ? markInternalResponse(covered) : covered;
  }
  if (!verifiedApi) return response;
  return markInternalResponse(await response);
};

export const handle: Handle = async ({ event, resolve }) => {
  const internal = isInternalRequest(event.request);
  if (hasInternalHeader(event.request.headers) && !internal) {
    return problem(new Failure(403, 'origin_denied'));
  }
  const isData = event.isDataRequest || event.url.pathname.endsWith('/__data.json');
  const route = event.route.id;
  const searchPage = isSearchPage(route);
  const detailPage = route === '/pic/[id]' || route === '/artist/[id]';

  if (!internal) {
    let client = '';
    try {
      client = event.getClientAddress();
    } catch {
      /* internal or local adapter call */
    }
    const probe = verifyProbeRequest(event.request, bindings.PROBE_KEY);
    if (probe === 'invalid') return problem(new Failure(403, 'origin_denied'));
    if (probe !== 'valid') {
      try {
        rejectAutomatedRequest(event.request, event.url, client);
      } catch (error) {
        if (isData || /^\/(?:v1|account|boot|announcements|jdc)(?:\/|$)/.test(event.url.pathname)) {
          return problem(error);
        }
        return new Response(null, {
          status: 403,
          headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
        });
      }
      if (isData || searchPage || detailPage) {
        try {
          if (isData) {
            const site = event.request.headers.get('sec-fetch-site')?.toLowerCase();
            if (site && site !== 'same-origin') throw new Failure(403, 'origin_denied');
          }
          checkRate('ssr-page', client, 60);
          if (detailPage && event.params.id) {
            checkEnumeration('ssr-enum', client, Number(event.params.id), 60);
          }
        } catch (error) {
          return problem(error);
        }
      }
    }
  }

  return withRequestBoot(async () => {
    // Hydration replays the server fetch. Retain only the cache vetoes so a
    // stale fallback or a partial review cannot become a fresh client entry.
    const response = await resolve(event, {
      filterSerializedResponseHeaders: (name, value) =>
        (name === 'x-pixiviz-cache' && value === 'stale') ||
        (name === 'x-pixiviz-review' && value === 'local-only'),
    });
    const headers = new Headers(response.headers);
    headers.set('referrer-policy', 'no-referrer');
    headers.set('x-content-type-options', 'nosniff');
    if (headers.get('content-type')?.startsWith('text/html')) headers.set('x-pixiviz-build', version);
    if (event.route.id === '/shell' && !event.isDataRequest) {
      const { endpoints, mail, directory } = await getBoot();
      const { revision, expiresAt } = directory;
      const info: ShellInfo = {
        endpoints,
        mail,
        revision,
        expiresAt,
        recoveryEndpoint: recoveryEndpoint(endpoints),
      };
      headers.set('x-pixiviz-shell', JSON.stringify(info));
      headers.set('x-robots-tag', 'noindex');
      headers.set('cache-control', 'no-store');
    }
    const robots = robotsDirective(event.route.id);
    if (robots) headers.set('x-robots-tag', robots);
    if (searchPage || /^\/(?:account|admin|open|history|collection)(?:\/|$)/.test(event.url.pathname)) {
      headers.set('cache-control', 'private, no-store');
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });
};
