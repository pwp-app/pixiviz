import { call } from '#lib/api.ts';
import type { PageLoad } from './$types';
export const load: PageLoad = async ({ params, fetch, parent, url }) => {
  const { boot } = await parent();
  const detail = await call(fetch, boot.directory, 'illust/detail', { id: params.id });
  return {
    detail,
    page: Number(url.searchParams.get('page')) || 1,
    mobileDownload: url.searchParams.get('mobileDownload') === 'true',
  };
};
