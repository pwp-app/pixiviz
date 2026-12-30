import type { Gallery } from '#core/contracts.ts';
import { covers } from '#lib/featured.ts';

// Only for the home page, after local moderation or remote nodeResponse.
// Kit serializes the response for hydration. Return the five candidates it
// will actually use, leaving the public related-works endpoint untouched.
async function shortlist(response: Response) {
  if (!response.ok) return response;
  const data = (await response.json()) as Gallery;
  const headers = new Headers({ 'cache-control': 'no-store' });
  if (response.headers.get('x-pixiviz-cache') === 'stale') headers.set('x-pixiviz-cache', 'stale');
  if (response.headers.get('x-pixiviz-review') === 'local-only')
    headers.set('x-pixiviz-review', 'local-only');
  const cors = response.headers.get('access-control-allow-origin');
  if (cors) headers.set('access-control-allow-origin', cors);
  return Response.json({ illusts: covers(data.illusts), has_more: false }, { headers });
}

export async function coverResponse(
  request: Promise<Response>,
  waitUntil: (pending: Promise<unknown>) => void,
  budget = 100,
) {
  // A slow upstream should not delay the entire ranking. Resolve the race
  // before Kit captures the body so hydration sees the same cover as SSR.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      request,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), budget);
      }),
    ]);
    if (result) return await shortlist(result);
    // The API commits approved snapshots before returning its response.
    waitUntil(request.then((late) => late.body?.cancel()).catch(() => {}));
    return Response.json(
      { illusts: [], has_more: false },
      {
        headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
      },
    );
  } finally {
    clearTimeout(timer);
  }
}
