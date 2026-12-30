import { call } from '#lib/api.ts';
import type { PageLoad } from './$types';
export const load: PageLoad = async ({ fetch, parent, params, url }) => {
  const { boot } = await parent();
  const word = params.keyword;
  const param = url.searchParams.get('target');
  const target = param === 'tag' || param === 'exact' ? param : 'text';
  const first = await call(fetch, boot.directory, 'illust/search', { word, target });
  return { first, keyword: first.error ? '' : word, target };
};
