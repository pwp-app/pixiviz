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

// SvelteKit embeds load() fetch responses into HTML for hydration, including
// bytes read via response.body. Clean a remote response BEFORE that happens.
// Only keep the CORS permission, never arbitrary response headers or errors.
export async function nodeResponse(url: URL, upstream: Response) {
  const cors = upstream.headers.get('access-control-allow-origin');
  let output: Response;
  try {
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
    output = Response.json(data);
  } catch (error) {
    output = problem(error);
  }
  output.headers.set('cache-control', 'no-store');
  if (cors) output.headers.set('access-control-allow-origin', cors);
  return output;
}
