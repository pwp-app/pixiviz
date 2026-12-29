import type { Handle, HandleFetch } from '@sveltejs/kit/hooks';
import '#core/safety/worker.ts';
import { nodeResponse } from '#lib/server/node-response.ts';

export const handleFetch: HandleFetch = async ({ event, request, fetch }) => {
  const url = new URL(request.url);
  const response = await fetch(request);
  if (url.origin !== event.url.origin && /^\/v1\/(?:illust|user|ugoira|search)\//.test(url.pathname))
    return nodeResponse(url, response);
  return response;
};

export const handle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  const headers = new Headers(response.headers);
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-content-type-options', 'nosniff');
  if (/^\/(?:search|usearch|account|admin|open|history|collection)(?:\/|$)/.test(event.url.pathname)) {
    headers.set('cache-control', 'private, no-store');
    headers.set('x-robots-tag', 'noindex, nofollow');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
