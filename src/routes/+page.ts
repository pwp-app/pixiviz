import { call } from '#lib/api.ts';
import { featured, panoramic } from '#lib/featured.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { boot } = await parent();
  const period = url.searchParams.get('mode');
  const mode = period === 'month' || period === 'week' ? period : 'day';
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
      AbortSignal.timeout(3200),
    ).catch(() => undefined));
  return { mode, first, slides: featured(rec?.value?.illusts || [], ranked) };
};
