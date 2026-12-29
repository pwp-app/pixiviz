import { api } from '#core/pixiv/api.ts';
import { problem, Failure } from '#core/http.ts';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, params, getClientAddress }) => {
  if (params.path.includes('search') && !(await getBoot()).directory.settings.search) {
    return problem(new Failure(503, 'search_disabled'));
  }
  let address = '';
  try {
    address = getClientAddress();
  } catch {
    /* anonymous internal fetch */
  }
  return api(request, bindings, address);
};
export const HEAD = GET;
export const OPTIONS: RequestHandler = ({ request }) => api(request, bindings);
