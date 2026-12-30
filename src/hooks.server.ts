import type { Handle, HandleFetch } from '@sveltejs/kit/hooks';
import '#core/safety/worker.ts';
import { waitUntil } from 'cloudflare:workers';
import { version } from '$app/env';
import { getBoot, recoveryEndpoint } from '#lib/server/directory.ts';
import type { ShellInfo } from '#lib/directory.ts';
import { identifyNodeRequest } from '#core/node-headers.ts';
import { isSearchPage, robotsDirective } from '#lib/links.ts';
import { coverResponse } from '#lib/server/cover-response.ts';
import { nodeResponse } from '#lib/server/node-response.ts';

export const handleFetch: HandleFetch = async ({ event, request, fetch }) => {
  const url = new URL(request.url);
  if (url.origin === event.url.origin && url.pathname === '/boot') {
    request.headers.set('user-agent', event.request.headers.get('user-agent') || '');
  }
  const remote =
    url.origin !== event.url.origin && /^\/v1\/(?:illust|user|ugoira|search)\//.test(url.pathname);
  if (remote) identifyNodeRequest(request.headers, event.url.origin);
  const pending = fetch(request);
  const response = remote ? nodeResponse(url, pending, event.url.origin) : pending;
  if (event.route.id === '/' && url.pathname === '/v1/illust/related') {
    return coverResponse(response, waitUntil);
  }
  return response;
};

export const handle: Handle = async ({ event, resolve }) => {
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
  if (
    isSearchPage(event.route.id) ||
    /^\/(?:account|admin|open|history|collection)(?:\/|$)/.test(event.url.pathname)
  ) {
    headers.set('cache-control', 'private, no-store');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
