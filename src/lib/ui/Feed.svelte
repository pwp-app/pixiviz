<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from 'svelte';
  import Loader from '@lucide/svelte/icons/loader-circle';
  import { invalidateAll, snapshot } from '$app/navigation';
  import type { Gallery as Batch } from '#core/contracts.ts';
  import { call, type Params, type Result } from '#lib/api.ts';
  import type { Tile } from '#lib/library.ts';
  import { feeds } from '#lib/client/back.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { explain } from '#lib/client/errors.ts';
  import Gallery from './Gallery.svelte';
  import Empty from './Empty.svelte';

  let {
    initial,
    route,
    params,
    ranked = false,
    priority = false,
    empty = '没有找到作品',
    previewLimit,
    children,
  }: {
    initial: Result<Batch>;
    route: 'illust/rank' | 'illust/search' | 'illust/related' | 'user/illusts';
    params: Params;
    ranked?: boolean;
    priority?: boolean;
    empty?: string;
    previewLimit?: number;
    children?: Snippet<[Tile[], boolean]>;
  } = $props();

  const app = context();
  const controller = new AbortController();
  const seed = untrack(() => initial.value);
  const related = untrack(() => route === 'illust/related');
  let items = $state.raw<Tile[]>(seed?.illusts || []);
  let more = $state(seed?.has_more || false);
  let current = $state(seed?.local_only ? 0 : 1);
  let loading = $state(false);
  let showProgress = $state(false);
  let failure = $state('');
  let emptyPages = 0;
  let knownIds: Set<number> | undefined;
  let target = $state<HTMLDivElement>();
  let auto = $state(true);
  const displayed = $derived.by(() => {
    if (!related) return items;
    const works = items.filter((item) => item.id !== Number(params.id) && !app.isBlocked(item.id));
    return previewLimit ? works.slice(0, previewLimit) : works;
  });
  // A sidebar preview can supplement the local catalog from upstream pages 1
  // and 2, even when the first page duplicates the catalog. Keep the full feed
  // and its cursor intact for switches to the mobile layout.
  const canLoad = $derived(
    more && (!previewLimit || (displayed.length < previewLimit && current < 2 && app.online)),
  );
  onDestroy(() => controller.abort());

  // Related works mount after their first client request, when the router may
  // already have clamped the restored scroll position to the loading skeleton.
  if (related) snapshot({ id: 'related-feed', capture, restore });

  export function capture() {
    if (current < 2 && (!related || !window.scrollY)) return;
    const tiles = items.map(({ id, title, user, width, height, image_urls, type, page_count, rank }) => ({
      id,
      title,
      user,
      width,
      height,
      image_urls,
      type,
      page_count,
      rank,
    }));
    return feeds.save({ items: tiles, current, more, top: window.scrollY }, tiles.length);
  }
  export function restore(key: unknown) {
    const value = feeds.take(key);
    if (!value || !seed || seed.illusts.some((item, i) => item.id !== value.items[i]?.id)) return;
    if (related && !seed.has_more && seed.illusts.length !== value.items.length) return;
    items = value.items;
    knownIds = undefined;
    current = value.current;
    more = value.more;
    if (related && value.top > window.scrollY) {
      void tick().then(() => {
        if (!controller.signal.aborted) window.scrollTo(0, value.top);
      });
    }
  }

  async function next() {
    if (!canLoad || loading || controller.signal.aborted) return;
    loading = true;
    failure = '';
    // Keep fast pages silent, including for the live region. Never delay the cards.
    const progress = setTimeout(() => (showProgress = true), 200);
    try {
      const page = current + 1;
      const result = await call(fetch, app.config, route, { ...params, page }, controller.signal);
      if (controller.signal.aborted || current + 1 !== page) return;
      if (!result.value) {
        failure = explain(result.error);
        return;
      }
      const occupied = (knownIds ??= new Set(items.map(({ id }) => id)));
      if (related) occupied.add(Number(params.id));
      const fresh = result.value.illusts.filter(({ id }) => !occupied.has(id) && occupied.add(id));
      if (fresh.length) items = [...items, ...fresh];
      current++;
      more = result.value.has_more && current < 100;
      emptyPages = fresh.length ? 0 : emptyPages + 1;
      auto = emptyPages < 2;
    } catch {
      if (!controller.signal.aborted) failure = '加载下一页失败。';
    } finally {
      clearTimeout(progress);
      showProgress = false;
      loading = false;
    }
  }
  $effect(() => {
    if (!canLoad || !auto || loading || failure || !app.online) return;
    if (previewLimit) {
      void next();
      return;
    }
    if (!target || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void next();
      },
      // The next cards fill shorter columns before the end of the grid.
      // Fetch their dimensions ahead of the 600px thumbnail reveal margin.
      { rootMargin: '0px 0px 900px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  });
</script>

{#if initial.error}
  <Empty reason={initial.error} retry={() => invalidateAll()} />
{:else}
  {#if children}
    {@render children(displayed, canLoad)}
  {:else if items.length}
    <Gallery {items} {ranked} {priority} />
  {:else if !more}
    <Empty title={empty} message={route === 'illust/search' ? '试试其他关键词或匹配方式。' : undefined} />
  {/if}
  {#if canLoad || (!children && items.length)}
    <div class="tail" bind:this={target} aria-live="polite">
      {#if canLoad}
        {#if failure}<span>{failure}</span>{/if}
        {#if showProgress}
          <span class="row progress"><Loader class="spin" size={16} aria-hidden="true" />正在加载作品…</span>
        {:else if !loading && (!previewLimit || failure)}
          <button class="btn" onclick={next}>{failure ? '重新加载' : '加载更多'}</button>
        {/if}
      {:else}
        <span>已显示全部作品</span>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .tail {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 52px;
    color: var(--muted);
    font-size: 14px;
    gap: 12px;
    padding-top: 12px;
  }
  .progress {
    animation: appear 0.16s backwards;
  }
  .progress :global(svg) {
    color: var(--accent);
  }
</style>
