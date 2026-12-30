import type { Images, Payload } from '#core/contracts.ts';
import { Failure } from '#core/http.ts';
import { imagePath } from '#core/images.ts';
import { activePolicy, query, type ApiEnv } from '#core/pixiv/api.ts';
import { withdrawalLifetime } from '#core/pixiv/catalog.ts';
import { artwork } from '#core/pixiv/normalize.ts';
import { parseQuery } from '#core/pixiv/query.ts';

type Verdict = { policy: string; card: string | null; checked: number };

async function preview(env: ApiEnv, policy: string, id: number, path: string) {
  if (!env.DB) return;
  const result = await env.DB.prepare(
    "SELECT '' AS policy,NULL AS card,checked FROM art_withdrawals WHERE id=? AND checked>=? " +
      'UNION ALL SELECT policy,card,checked FROM art_cards WHERE slot=? AND id=? LIMIT 1',
  )
    .bind(id, Math.floor(Date.now() / 1000) - withdrawalLifetime, id % 16384, id)
    .first<Verdict>();
  if (!result) return;
  if (result.card === null) return false;
  const age = Math.floor(Date.now() / 1000) - result.checked;
  if (age < 0 || age >= 1800 || result.policy !== policy) return;
  const item = artwork(JSON.parse(result.card));
  if (!item || item.id !== id) return false;
  if (imagePath(item.image_urls.medium) === path || imagePath(item.image_urls.large) === path) return true;
}

function matches(data: Payload, id: number, path: string) {
  if ('ugoira_metadata' in data) return imagePath(data.ugoira_metadata.zip_urls.medium) === path;
  if (!('illust' in data) || data.illust.id !== id) return false;
  const { image_urls, meta_single_page, meta_pages } = data.illust;
  const contains = (urls: Images) => Object.values(urls).some((url) => imagePath(url) === path);
  return (
    contains(image_urls) ||
    imagePath(meta_single_page.original_image_url) === path ||
    meta_pages.some((page) => contains(page.image_urls))
  );
}

export async function mediaVerdict(env: ApiEnv, id: number, path: string) {
  const { effective, policy } = activePolicy(env);
  const card = await preview(env, policy, id, path);
  if (card !== undefined || effective === 'web') return card;

  // Share the API's filtered detail/animation snapshot, including its
  // withdrawal checks. A stale response cannot authorize a new image fetch.
  const route = path.endsWith('.zip') ? 'ugoira/meta' : 'illust/detail';
  const q = parseQuery(new URL('https://pixiviz.invalid/v1/' + route + '?id=' + id));
  const result = await query(q, env);
  if (result.headers.get('x-pixiviz-cache') === 'stale') throw new Failure(503, 'upstream_unavailable');
  if (matches(await result.json(), id, path)) {
    if (
      result.headers.get('x-pixiviz-review') === 'local-only' ||
      result.headers.get('x-pixiviz-cache') === 'write-failed'
    )
      return 'local-only' as const;
    return true;
  }
  // An unknown path is specific to this request. Returning false would
  // block the entire work, including its legitimate pages.
  throw new Failure(403, 'invalid_image');
}
