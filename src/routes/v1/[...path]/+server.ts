import { waitUntil } from 'cloudflare:workers';
import { edgeCache } from '#core/edge.ts';
import { api } from '#core/pixiv/api.ts';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
import { publicSource } from '#lib/server/public-node.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, url, params, getClientAddress }) => {
  const search = params.path.includes('search');
  const directory =
    search || (bindings.PUBLIC_NODE && params.path !== 'ping') ? (await getBoot()).directory : undefined;
  if (search && !directory?.settings.search) {
    return api(request, { ...bindings, SEARCH_DISABLED: '1' });
  }
  let address = '';
  try {
    address = getClientAddress();
  } catch {
    /* anonymous internal fetch */
  }
  const source = publicSource(bindings.PUBLIC_NODE, directory, url, bindings.NODE_AUTH_SECRET);
  return api(
    request,
    { ...bindings, waitUntil, publicSource: source, edge: edgeCache(url.origin, waitUntil) },
    address,
  );
};
export const HEAD = GET;
export const OPTIONS: RequestHandler = ({ request }) => api(request, bindings);
