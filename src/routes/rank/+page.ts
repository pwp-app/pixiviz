import { modes, type Mode } from '#core/contracts.ts';
import { call } from '#lib/api.ts';
import type { PageLoad } from './$types';
export const load: PageLoad = async ({ fetch, parent, url }) => {
  const { boot } = await parent();
  const param = url.searchParams.get('mode') || 'day';
  const mode = Object.hasOwn(modes, param) ? (param as Mode) : 'day';
  const date = url.searchParams.get('date') || '';
  const first = await call(fetch, boot.directory, 'illust/rank', { mode, date });
  // Rankings normally lag the current date in Japan by two days.
  const latest = new Date(Date.now() + (9 - 48) * 3600000).toISOString().slice(0, 10);
  return { first, mode, date, latest };
};
