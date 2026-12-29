import { call } from '#lib/api.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, parent, fetch }) => {
  const { boot } = await parent();
  const id = params.id;
  const [profile, works] = await Promise.all([
    call(fetch, boot.directory, 'user/detail', { id }),
    call(fetch, boot.directory, 'user/illusts', { id }),
  ]);
  return { profile, works, id };
};
