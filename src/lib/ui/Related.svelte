<script lang="ts">
  import { onMount } from 'svelte';
  import { Skeleton } from '@any-design/anyui/svelte';
  import Images from '@lucide/svelte/icons/images';
  import Refresh from '@lucide/svelte/icons/refresh-cw';
  import Right from '@lucide/svelte/icons/arrow-right';
  import type { Gallery as Batch } from '#core/contracts.ts';
  import { type Result, call } from '#lib/api.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { nearbyPreviews } from '#lib/client/previews.svelte.ts';
  import { explain } from '#lib/client/errors.ts';
  import Picture from './Picture.svelte';
  import Gallery from './Gallery.svelte';
  import Feed from './Feed.svelte';

  let {
    id,
    artist,
    compact,
    canvasHeight,
  }: { id: number; artist: number; compact: boolean; canvasHeight: number } = $props();
  const app = context();
  const { visible, revealNearby } = nearbyPreviews(300);
  const controller = new AbortController();
  let first = $state.raw<Result<Batch>>();
  let heading = $state<HTMLHeadingElement>();
  let width = $state(0);
  const gap = 10;
  const previewLimit = $derived.by(() => {
    if (!compact) return;
    if (!heading || !width || !canvasHeight) return 9;
    // The heading is positioned relative to the detail, alongside the canvas.
    const available = canvasHeight - heading.offsetTop - heading.offsetHeight;
    const stride = (width + gap) / 3;
    const rows = Math.round((available + gap) / stride);
    return Math.max(3, Math.min(5, rows)) * 3;
  });

  async function load() {
    first = undefined;
    try {
      first = await call(fetch, app.config, 'illust/related', { id, page: 1, local: 1 }, controller.signal);
    } catch {
      if (!controller.signal.aborted) first = { value: null, error: 'unavailable' };
    }
  }
  onMount(() => {
    void load();
    return () => controller.abort();
  });
</script>

{#snippet empty(reason?: string)}
  <div class="empty">
    {#if reason && !['filtered', 'not_found'].includes(reason)}
      <p role="status">{explain(reason, '暂时无法加载相关作品。')}</p>
      <button class="link" onclick={load}><Refresh size={15} />重新加载相关作品</button>
    {:else}
      <p class="row" role="status"><Images size={17} aria-hidden="true" />暂无相关作品</p>
      <a class="link" href={'/artist/' + artist}>看看画师的其他作品<Right size={15} /></a>
    {/if}
  </div>
{/snippet}

<section class="similar" aria-label="相关作品" style:--tile-gap={gap + 'px'}>
  <h2 bind:this={heading} bind:clientWidth={width}>相关作品</h2>
  {#if !first}
    <div class="tiles" role="status" aria-label="正在加载相关作品">
      {#each Array(previewLimit ?? 9) as _, i (i)}
        <Skeleton shape="block" style="width:100%;height:auto;aspect-ratio:1" />
      {/each}
    </div>
  {:else if !first.value}
    {@render empty(first.error)}
  {:else}
    <Feed route="illust/related" params={{ id }} initial={first} {previewLimit}>
      {#snippet children(works, more)}
        {#if !works.length}
          {#if !more}{@render empty()}{/if}
        {:else if compact}
          <div class="tiles">
            {#each works as work, i (work.id)}
              <a
                data-art-id={work.id}
                data-preview={work.id}
                aria-label={work.title}
                href={'/pic/' + work.id}
                title={work.title}
                {@attach revealNearby}
              >
                <Picture
                  src={work.image_urls.medium}
                  fallback={work.image_urls.large}
                  defer={i >= 6 && !visible[work.id]}
                  blurhash={work.image_urls.blurhash}
                  alt={work.title}
                />
              </a>
            {/each}
          </div>
        {:else}
          <Gallery items={works} />
        {/if}
      {/snippet}
    </Feed>
  {/if}
</section>

<style>
  section {
    margin-top: 20px;
  }
  h2 {
    font-size: 19px;
    padding-bottom: 14px;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--tile-gap);
  }
  .tiles a {
    display: block;
    aspect-ratio: 1;
    background: var(--soft);
    border-radius: var(--a-radius-sm);
    overflow: hidden;
    box-shadow: var(--card-shadow);
  }
  .tiles a:hover {
    box-shadow: var(--cover-shadow);
    transform: translateY(-2px);
  }
  .empty {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 4px 12px;
    color: var(--muted);
    font-size: 14px;
  }
  .empty .link {
    min-height: 40px;
  }
  @media (max-width: 900px) {
    section {
      margin-top: 28px;
    }
    h2 {
      font-size: 21px;
    }
  }
</style>
