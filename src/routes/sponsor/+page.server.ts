import { waitUntil } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
import { array, plain, record, safeLink } from '#core/contracts.ts';
import { edgeCache } from '#core/edge.ts';
import { filtered } from '#core/safety/filter.ts';
import { policyHash } from '#core/safety/version.ts';
import { limitedText } from '#core/http.ts';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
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

type Info = { amounts: number[]; timestamp: string; list: ReturnType<typeof _supporters> };

export const load: PageServerLoad = async ({ fetch, url }) => {
  const boot = await getBoot();
  const all = url.searchParams.get('all') === '1';
  const api = safeLink(bindings.SPONSOR_API)?.replace(/\/$/, '');
  if (!boot.directory.settings.sponsor || !api) return { enabled: false, all, info: null };
  const edge = edgeCache(url.origin, waitUntil);
  const key =
    'sponsors/' +
    createHash('sha256')
      .update(JSON.stringify([api, policyHash, all]))
      .digest('hex');
  const hit = await edge?.get(key);
  if (hit) {
    const info: Info | null = await hit.json().catch(() => null);
    if (info) return { enabled: true, all, info };
  }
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
    const info: Info = {
      amounts: [amount(meters.last_month), amount(meters.current_month), amount(meters.total)],
      timestamp: plain(current.last_update_time, 48),
      list: _supporters(all ? history?.sponsors : record(current.sponsors).current, all),
    };
    // Only retain fields already shown publicly, never the upstream account data.
    edge?.put(key, JSON.stringify(info), 60);
    return { enabled: true, all, info };
  } catch {
    return { enabled: true, all, info: null };
  }
};
