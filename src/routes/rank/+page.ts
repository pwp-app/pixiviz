import { browser } from '$app/env';
import { modes, type Gallery, type Mode } from '#core/contracts.ts';
import { call, peekCall, type Result } from '#lib/api.ts';
import { isApiCacheActive } from '#lib/client/api-cache.ts';
import type { PageLoad } from './$types';

const CLIENT_FAST_HIT_MS = 24;

export const load: PageLoad = async ({ fetch, parent, url }) => {
  const { boot } = await parent();
  const param = url.searchParams.get('mode') || 'day';
  const mode = Object.hasOwn(modes, param) ? (param as Mode) : 'day';
  const date = url.searchParams.get('date') || '';
  // Rankings normally lag the current date in Japan by two days.
  const latest = new Date(Date.now() + (9 - 48) * 3600000).toISOString().slice(0, 10);

  if (!browser || !isApiCacheActive()) {
    const first = await call(fetch, boot.directory, 'illust/rank', { mode, date });
    return {
      first,
      pendingFirst: undefined as Promise<Result<Gallery>> | undefined,
      mode,
      date,
      latest,
    };
  }

  const memHit = peekCall(boot.directory, 'illust/rank', { mode, date });
  if (memHit) {
    return { first: memHit, pendingFirst: undefined, mode, date, latest };
  }

  const rankTask = call(globalThis.fetch, boot.directory, 'illust/rank', { mode, date });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fast = await Promise.race([
    rankTask.then((result) => ({ settled: true as const, result })),
    new Promise<{ settled: false }>((resolve) => {
      timer = setTimeout(() => resolve({ settled: false }), CLIENT_FAST_HIT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (fast.settled) {
    return { first: fast.result, pendingFirst: undefined, mode, date, latest };
  }
  return { first: null, pendingFirst: rankTask, mode, date, latest };
};
