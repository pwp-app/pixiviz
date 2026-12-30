<script lang="ts">
  import { onMount } from 'svelte';
  import { Skeleton } from '@any-design/anyui/svelte';
  import Left from '@lucide/svelte/icons/chevron-left';
  import Right from '@lucide/svelte/icons/chevron-right';
  import type { Gallery } from '#core/contracts.ts';
  import { type Result, call } from '#lib/api.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import Picture from './Picture.svelte';
  import Feed from './Feed.svelte';

  let {
    id,
    compact,
    first = $bindable(),
  }: { id: number; compact: boolean; first?: Result<Gallery> } = $props();
  const app = context();
  let start = $state(0);
  let items = $state.raw<Gallery['illusts']>([]);
  let visibleItems = $derived(items.filter((item) => !app.isBlocked(item.id)));
  let more = $state(true);
  let loading = $state(false);
  let error = $state(false);
  let current = 0;
  let local = true;
  const controller = new AbortController();
  const size = 6;
  async function load() {
    if (loading || !more) return;
    loading = true;
    error = false;
    try {
      const batch = await call(
        fetch,
        app.config,
        'illust/related',
        { id, page: current + 1, ...(local ? { local: 1 } : {}) },
        controller.signal,
      );
      if (!batch.value) {
        error = true;
        first ??= batch;
        return;
      }
      const seen = new Set(items.map((item) => item.id));
      const fresh = batch.value.illusts.filter(
        (item) => item.id !== id && !seen.has(item.id) && seen.add(item.id),
      );
      items = [...items, ...fresh];
      if (local) first = { value: { ...batch.value, illusts: fresh }, error: null };
      local = false;
      if (!batch.value.local_only) current++;
      more = batch.value.has_more && current < 100;
    } catch {
      error = !controller.signal.aborted;
    } finally {
      loading = false;
    }
  }
  async function next() {
    if (loading) return;
    // Upstream page one may contain only works already recommended from
    // the local catalog. Skip one duplicate batch without an unbounded loop.
    for (let attempt = 0; start + size >= visibleItems.length && more && attempt < 2; attempt++) {
      await load();
      if (error || controller.signal.aborted) return;
    }
    if (start + size < visibleItems.length) start += size;
  }
  onMount(() => {
    if (!first?.value) void load();
    else {
      items = first.value.illusts;
      local = false;
      current = first.value.local_only ? 0 : 1;
      more = first.value.has_more;
    }
    return () => controller.abort();
  });
</script>

<section>
  <header>
    <h2>相关作品</h2>
    {#if compact}
      <div class="row">
        <button
          class="icon"
          aria-label="上一组相关作品"
          disabled={!start || loading}
          onclick={() => (start -= size)}
        >
          <Left size={19} />
        </button>
        <button
          class="icon"
          aria-label="下一组相关作品"
          disabled={loading || (start + size >= visibleItems.length && !more)}
          onclick={next}
        >
          <Right size={19} />
        </button>
      </div>
    {/if}
  </header>
  {#if !compact && first?.value}
    <Feed route="illust/related" params={{ id }} initial={first} />
  {:else}
    <div class="tiles">
      {#each visibleItems.slice(start, start + size) as work (work.id)}
        <a data-art-id={work.id} aria-label={work.title} href={'/pic/' + work.id} title={work.title}>
          <Picture
            src={work.image_urls.medium}
            fallback={work.image_urls.large}
            blurhash={work.image_urls.blurhash}
            alt={work.title}
          />
        </a>
      {:else}
        {#if loading}
          {#each Array(size) as _, i (i)}
            <Skeleton shape="block" style="width:100%;height:auto;aspect-ratio:1" />
          {/each}
        {/if}
      {/each}
    </div>
    {#if error}<button class="link" onclick={load}>重新获取相关作品</button>
    {:else if !loading && !visibleItems.length}<small class="muted">暂无相关作品</small>{/if}
  {/if}
</section>

<style>
  section {
    margin-top: 20px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }
  h2 {
    font-size: 19px;
  }
  .row {
    gap: 0;
  }
  .icon {
    width: 32px;
    height: 32px;
  }
  .icon :global(svg) {
    filter: drop-shadow(var(--icon-shadow));
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  a {
    display: block;
    aspect-ratio: 1;
    border-radius: var(--a-radius-sm);
    overflow: hidden;
    box-shadow: var(--card-shadow);
  }
  a:hover {
    box-shadow: var(--cover-shadow);
    transform: translateY(-2px);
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
