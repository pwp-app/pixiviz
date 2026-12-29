import { record } from '#core/contracts.ts';
import { Failure, limitedText, problem, statusFailure } from '#core/http.ts';
import { restorePublic } from '#core/pixiv/public.ts';
import { parseQuery } from '#core/pixiv/query.ts';

const reasons = new Set([
  'filtered',
  'search_disabled',
  'moderation_budget',
  'moderation_unavailable',
  'not_found',
  'invalid_parameters',
  'rate_limited',
  'artist_search_requires_auth',
  'authorization_expired',
  'authorization_unavailable',
  'authorization_cooldown',
]);

export async function readNodePayload(url: URL, upstream: Response) {
  const query = parseQuery(url);
  if (upstream.status >= 300 && upstream.status < 400) {
    void upstream.body?.cancel();
    throw new Failure(403, 'origin_denied');
  }
  if (!upstream.ok) {
    let reason: unknown;
    try {
      reason = record(JSON.parse(await limitedText(upstream, 8192))).error;
    } catch {
      // A denial with an empty or invalid response body is still a denial.
    }
    if (typeof reason === 'string' && reasons.has(reason)) throw new Failure(upstream.status, reason);
    if (upstream.status >= 400 && upstream.status < 500) throw new Failure(upstream.status, 'unavailable');
    throw statusFailure(upstream);
  }
  const body: unknown = JSON.parse(await limitedText(upstream, 8 * 1024 * 1024));
  const data = restorePublic(query, body);
  if (!data) throw new Failure(502, 'invalid_upstream');
  return data;
}

// SvelteKit embeds load() fetch responses into HTML for hydration, including
// bytes read via response.body. Clean a remote response BEFORE that happens.
// Only keep the CORS permission, never arbitrary response headers or errors.
export async function nodeResponse(url: URL, pending: Response | Promise<Response>, siteOrigin?: string) {
  let cors: string | null = null;
  let output: Response;
  try {
    const upstream = await pending;
    cors = upstream.headers.get('access-control-allow-origin');
    output = Response.json(await readNodePayload(url, upstream));
  } catch (error) {
    output = problem(error);
    // Kit enforces CORS during SSR. Return our own sanitized error to the
    // calling site so a denial never becomes a retryable network exception.
    // A successful response still requires the node's explicit permission.
    if (siteOrigin) cors = siteOrigin;
  }
  output.headers.set('cache-control', 'no-store');
  if (cors) output.headers.set('access-control-allow-origin', cors);
  return output;
}
