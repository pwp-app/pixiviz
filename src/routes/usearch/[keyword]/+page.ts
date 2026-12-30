import { call } from '#lib/api.ts';
import type { PageLoad } from './$types';
export const load: PageLoad = async ({ fetch, parent, params }) => {
  const { boot } = await parent();
  const keyword = params.keyword;
  const first = await call(fetch, boot.directory, 'user/search', { keyword });
  return { first, keyword: first.error ? '' : keyword };
};
