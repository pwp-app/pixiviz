<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Skeleton } from '@any-design/anyui/svelte';
  import { invalidateAll } from '$app/navigation';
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
  }: {
    initial: Result<Batch>;
    route: 'illust/rank' | 'illust/search' | 'illust/related' | 'user/illusts';
    params: Params;
    ranked?: boolean;
    priority?: boolean;
    empty?: string;
  } = $props();

  const app = context();
  const controller = new AbortController();
  const seed = untrack(() => initial.value);
  let items = $state.raw<Tile[]>(seed?.illusts || []);
  let more = $state(seed?.has_more || false);
  let current = $state(seed?.local_only ? 0 : 1);
  let loading = $state(false);
  let failure = $state('');
  let emptyPages = 0;
  let knownIds: Set<number> | undefined;
  let target = $state<HTMLDivElement>();
  let auto = $state(true);
  onDestroy(() => controller.abort());

  export function capture() {
    if (current < 2) return;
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
    return feeds.save({ items: tiles, current, more }, tiles.length);
  }
  export function restore(key: unknown) {
    const value = feeds.take(key);
    if (!value || !seed || seed.illusts.some((item, i) => item.id !== value.items[i]?.id)) return;
    items = value.items;
    knownIds = undefined;
    current = value.current;
    more = value.more;
  }

  async function next() {
    if (!more || loading || controller.signal.aborted) return;
    loading = true;
    failure = '';
    try {
      const page = current + 1;
      const result = await call(fetch, app.config, route, { ...params, page }, controller.signal);
      if (controller.signal.aborted || current + 1 !== page) return;
      if (!result.value) {
        failure = explain(result.error);
        return;
      }
      const occupied = (knownIds ??= new Set(items.map(({ id }) => id)));
      const fresh = result.value.illusts.filter(({ id }) => !occupied.has(id) && occupied.add(id));
      if (fresh.length) items = [...items, ...fresh];
      current++;
      more = result.value.has_more && current < 100;
      emptyPages = fresh.length ? 0 : emptyPages + 1;
      auto = emptyPages < 2;
    } catch {
      if (!controller.signal.aborted) failure = '加载下一页失败。';
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    if (!target || !auto || !more || loading || failure || !app.online || !window.IntersectionObserver)
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void next();
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  });
</script>

{#if initial.error}
  <Empty reason={initial.error} retry={() => invalidateAll()} />
{:else}
  {#if items.length}
    <Gallery {items} {ranked} {priority} />
  {:else if !more}
    <Empty title={empty} message={route === 'illust/search' ? '试试其他关键词或匹配方式。' : undefined} />
  {/if}
  <div class="tail" bind:this={target} aria-live="polite">
    {#if more}
      {#if failure}<span>{failure}</span>{/if}
      {#if loading}
        <div class="placeholders" aria-label="正在加载">
          {#each Array(5) as _, i (i)}<Skeleton shape="block" style="height:110px; width:100%;" />{/each}
        </div>
      {:else}
        <button class="btn" onclick={next}>{failure ? '重新加载' : '加载更多'}</button>
      {/if}
    {:else if items.length}
      <span>已显示全部作品</span>
    {/if}
  </div>
{/if}

<style>
  .tail {
    display: flex;
    flex-direction: column;
    align-items: center;
    color: var(--muted);
    font-size: 14px;
    gap: 12px;
    padding-top: 12px;
  }
  .placeholders {
    display: flex;
    width: 100%;
    gap: var(--gap);
  }
</style>
