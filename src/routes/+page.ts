import { browser } from '$app/env';
import { call } from '#lib/api.ts';
import { featured, panoramic } from '#lib/featured.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { boot } = await parent();
  const period = url.searchParams.get('mode');
  const mode: 'month' | 'week' | 'day' = period === 'month' || period === 'week' ? period : 'day';
  const first = await call(fetch, boot.directory, 'illust/rank', { mode });
  const ranked = first.value?.illusts || [];
  const seed = panoramic(ranked)[0] || ranked[0];
  const rec =
    seed &&
    (await call(
      fetch,
      boot.directory,
      'illust/related',
      { id: seed.id, local: 1 },
      // During SSR the fetch hook can keep a slow result warming the cache.
      // On client navigation use the current ranking if the node is slow.
      AbortSignal.timeout(browser ? 240 : 3200),
    ).catch(() => undefined));
  return { mode, first, slides: featured(rec?.value?.illusts || [], ranked) } as const;
};
