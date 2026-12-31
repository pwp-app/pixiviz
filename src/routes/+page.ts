import { browser } from '$app/env';
import type { Gallery } from '#core/contracts.ts';
import { call, peekCall, type Result } from '#lib/api.ts';
import { isApiCacheActive } from '#lib/client/api-cache.ts';
import { featured, panoramic } from '#lib/featured.ts';
import type { PageLoad } from './$types';

const CLIENT_FAST_HIT_MS = 24;
type Slides = ReturnType<typeof featured>;

function raceFast<T>(task: Promise<T>, ms = CLIENT_FAST_HIT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    task.then((result) => ({ settled: true as const, result })),
    new Promise<{ settled: false }>((resolve) => {
      timer = setTimeout(() => resolve({ settled: false }), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { boot } = await parent();
  const period = url.searchParams.get('mode');
  const mode: 'month' | 'week' | 'day' = period === 'month' || period === 'week' ? period : 'day';

  if (!browser || !isApiCacheActive()) {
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
        AbortSignal.timeout(browser ? 240 : 3200),
      ).catch(() => undefined));
    return {
      mode,
      first,
      pendingFirst: undefined as Promise<Result<Gallery>> | undefined,
      slides: featured(rec?.value?.illusts || [], ranked),
      pendingSlides: undefined as Promise<Slides | undefined> | undefined,
    };
  }

  const resolveSlides = async (first: Result<Gallery>) => {
    const ranked = first.value?.illusts || [];
    const seed = panoramic(ranked)[0] || ranked[0];
    if (!seed) return { slides: featured([], ranked), pendingSlides: undefined };
    const memRec = peekCall(boot.directory, 'illust/related', { id: seed.id, local: 1 });
    if (memRec) {
      return { slides: featured(memRec.value?.illusts || [], ranked), pendingSlides: undefined };
    }
    const relatedTask = call(globalThis.fetch, boot.directory, 'illust/related', {
      id: seed.id,
      local: 1,
    }).catch(() => undefined);
    const immediate = await raceFast(relatedTask);
    if (immediate.settled) {
      return {
        slides: featured(immediate.result?.value?.illusts || [], ranked),
        pendingSlides: undefined,
      };
    }
    return {
      slides: featured([], ranked),
      pendingSlides: relatedTask.then((rec) =>
        rec?.value?.illusts?.length ? featured(rec.value.illusts, ranked) : undefined,
      ),
    };
  };

  const memFirst = peekCall(boot.directory, 'illust/rank', { mode });
  if (memFirst) {
    const { slides, pendingSlides } = await resolveSlides(memFirst);
    return { mode, first: memFirst, pendingFirst: undefined, slides, pendingSlides };
  }

  const rankTask = call(globalThis.fetch, boot.directory, 'illust/rank', { mode });
  const fastRank = await raceFast(rankTask);
  if (fastRank.settled) {
    const { slides, pendingSlides } = await resolveSlides(fastRank.result);
    return { mode, first: fastRank.result, pendingFirst: undefined, slides, pendingSlides };
  }

  const pendingSlides = rankTask.then(async (first) => {
    const ranked = first.value?.illusts || [];
    const seed = panoramic(ranked)[0] || ranked[0];
    if (!seed) return featured([], ranked);
    const rec = await call(globalThis.fetch, boot.directory, 'illust/related', {
      id: seed.id,
      local: 1,
    }).catch(() => undefined);
    return featured(rec?.value?.illusts || [], ranked);
  });
  return { mode, first: null, pendingFirst: rankTask, slides: [] as Slides, pendingSlides };
};
