import { array, plain, record, safeLink } from '#core/contracts.ts';
import { filtered } from '#core/safety/filter.ts';
import { limitedText } from '#core/http.ts';
import { bindings } from '#lib/server/bindings.ts';
import type { PageServerLoad } from './$types';

const amount = (value: unknown) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0);

export function _supporters(raw: unknown, all: boolean) {
  return array(raw)
    .slice(0, 5000)
    .map((value) => {
      const row = record(value);
      const name = plain(row.name, 60);
      return {
        name: !name || name.includes('@') || filtered(name) ? '匿名发电员' : name,
        value: amount(all ? row.all_sum_amount : row.current_plan_price),
        avatar: safeLink(row.avatar),
      };
    })
    .sort((a, b) => b.value - a.value);
}

export const load: PageServerLoad = async ({ fetch, parent, url }) => {
  const { boot } = await parent();
  const all = url.searchParams.get('all') === '1';
  const api = safeLink(bindings.SPONSOR_API)?.replace(/\/$/, '');
  if (!boot.directory.settings.sponsor || !api) return { enabled: false, all, info: null };
  const load = async (endpoint: string) => {
    const response = await fetch(api + endpoint, {
      credentials: 'omit',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error();
    const body = record(JSON.parse(await limitedText(response, 3000000)));
    if (body.success !== true) throw new Error();
    return record(body.data);
  };
  try {
    const [current, history] = await Promise.all([load('/current'), all ? load('/allSponsors') : undefined]);
    const meters = record(current.amount);
    return {
      enabled: true,
      all,
      info: {
        amounts: [amount(meters.last_month), amount(meters.current_month), amount(meters.total)],
        timestamp: plain(current.last_update_time, 48),
        list: _supporters(all ? history?.sponsors : record(current.sponsors).current, all),
      },
    };
  } catch {
    return { enabled: true, all, info: null };
  }
};
