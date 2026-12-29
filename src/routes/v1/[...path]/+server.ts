import { api } from '#core/pixiv/api.ts';
import { problem, Failure } from '#core/http.ts';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
import { publicSource } from '#lib/server/public-node.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, url, params, getClientAddress }) => {
  const search = params.path.includes('search');
  const directory =
    search || (bindings.PUBLIC_NODE && params.path !== 'ping') ? (await getBoot()).directory : undefined;
  if (search && !directory?.settings.search) {
    return problem(new Failure(503, 'search_disabled'));
  }
  let address = '';
  try {
    address = getClientAddress();
  } catch {
    /* anonymous internal fetch */
  }
  const source = publicSource(bindings.PUBLIC_NODE, directory, url);
  return api(request, source ? { ...bindings, publicSource: source } : bindings, address);
};
export const HEAD = GET;
export const OPTIONS: RequestHandler = ({ request }) => api(request, bindings);
