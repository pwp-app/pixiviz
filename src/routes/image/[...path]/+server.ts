import { waitUntil } from 'cloudflare:workers';
import { previews } from '#core/image/cache.ts';
import { imageProxy } from '#core/image/handler.ts';
import { imagePath } from '#core/images.ts';
import { activePolicy } from '#core/pixiv/api.ts';
import { withdrawalLifetime } from '#core/pixiv/catalog.ts';
import { artwork } from '#core/pixiv/normalize.ts';
import { bindings } from '#lib/server/bindings.ts';
import type { RequestHandler } from './$types';

const cache = previews(waitUntil);

type Verdict = { policy: string; card: string | null; checked: number };

// Integrated deployments can reuse the exact preview URL from a recently
// approved public card, even on a cold isolate. Originals and unmatched paths
// still go through the public metadata check used by the standalone proxy.
async function mediaVerdict(id: number, path: string) {
  if (!bindings.DB) return;
  const result = await bindings.DB.prepare(
    "SELECT '' AS policy,NULL AS card,checked FROM art_withdrawals WHERE id=? AND checked>=? " +
      'UNION ALL SELECT policy,card,checked FROM art_cards WHERE slot=? AND id=? LIMIT 1',
  )
    .bind(id, Math.floor(Date.now() / 1000) - withdrawalLifetime, id % 16384, id)
    .first<Verdict>();
  if (!result) return;
  const age = Math.floor(Date.now() / 1000) - result.checked;
  if (result.card === null) return false;
  if (age < 0 || age >= 86400) return;
  if (age >= 1800 || result.policy !== activePolicy(bindings).policy) return;
  const item = artwork(JSON.parse(result.card));
  if (!item || item.id !== id) return false;
  if (imagePath(item.image_urls.medium) === path || imagePath(item.image_urls.large) === path) return true;
}

export const GET: RequestHandler = ({ request }) =>
  imageProxy(request, {
    previews: cache,
    ALLOWED_ORIGINS: bindings.ALLOWED_ORIGINS,
    mediaVerdict,
  });
export const HEAD = GET;
export const OPTIONS = GET;
