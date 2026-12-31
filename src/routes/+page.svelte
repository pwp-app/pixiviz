<script lang="ts">
  import Arrow from '@lucide/svelte/icons/arrow-up-right';
  import { snapshot } from '$app/navigation';
  import { navigating } from '$app/state';
  import type { PageProps } from './$types';
  import { dateString } from '#lib/links.ts';
  import { featured } from '#lib/featured.ts';
  import { discovery, siteDescription } from '#lib/seo.ts';
  import Seo from '#lib/ui/Seo.svelte';
  import Feature from '#lib/ui/Feature.svelte';
  import Feed from '#lib/ui/Feed.svelte';

  let { data }: PageProps = $props();
  let feed = $state<Feed>();
  let streamedFirst = $state.raw<NonNullable<PageProps['data']['first']> | null>(null);
  let upgradedSlides = $state.raw<PageProps['data']['slides'] | null>(null);
  $effect(() => {
    streamedFirst = null;
    const pending = data.pendingFirst;
    if (!pending) return;
    let cancelled = false;
    void pending.then((result) => {
      if (!cancelled) streamedFirst = result;
    });
    return () => {
      cancelled = true;
    };
  });
  $effect(() => {
    upgradedSlides = null;
    const pending = data.pendingSlides;
    if (!pending) return;
    let cancelled = false;
    void pending.then((next) => {
      if (!cancelled && next?.length) upgradedSlides = next;
    });
    return () => {
      cancelled = true;
    };
  });
  snapshot({
    id: 'home-feed',
    capture: () => feed?.capture(),
    restore: (value) => feed?.restore(value),
  });
  const first = $derived(data.first ?? streamedFirst);
  const periods = { day: '日榜', week: '周榜', month: '月榜' };
  const slides = $derived(
    upgradedSlides ?? (data.slides.length ? data.slides : featured([], first?.value?.illusts || [])),
  );
  const period = $derived(discovery[data.mode]);
  const cover = $derived(slides.at(0) ?? first?.value?.illusts.at(0));
  const artist = $derived(cover && ('artist' in cover ? cover.artist : cover.user.name));
  const pendingMode = $derived.by(() => {
    const to = navigating.to?.url;
    if (to?.pathname !== '/') return null;
    const raw = to.searchParams.get('mode');
    return raw === 'month' || raw === 'week' ? raw : 'day';
  });
</script>

<Seo
  card={'home/' + data.mode + (cover ? '/' + cover.id : '')}
  imageAlt={cover && period + ' · ' + artist + '《' + cover.title + '》'}
  title={'发现插画 · ' + period}
  description={data.mode === 'day'
    ? siteDescription
    : '浏览' + period + '插画，从精选作品认识画师，收藏喜欢的作品。'}
  ranking={first?.value}
  path={data.mode === 'day' ? '/' : '/?mode=' + data.mode}
/>
<div class="wrap">
  {#if !first}
    <h1 class="sr-only">发现插画</h1>
    <div class="hero-skeleton" aria-hidden="true"></div>
  {:else}
    {#if !slides.length}<h1 class="sr-only">发现插画</h1>{/if}
    <Feature items={slides} />
  {/if}
  <div class="heading">
    <div class="headline">
      <h2>{period}</h2>
      {#if first?.value?.local_only}<small>本地备选</small>{/if}
      {#if first?.value?.date}<small>{dateString(first.value.date, false)}</small>{/if}
    </div>
    <div class="filters">
      <nav class="seg" aria-label="榜单时段" data-sveltekit-preload-code="viewport">
        {#each Object.entries(periods) as [key, name] (key)}
          <a
            href={key === 'day' ? '/' : '/?mode=' + key}
            class={{
              pending: pendingMode === key && key !== data.mode,
              leaving: !!pendingMode && pendingMode !== key && key === data.mode,
            }}
            aria-current={key === data.mode ? 'page' : undefined}
            data-sveltekit-reset="false"
          >
            {name}
          </a>
        {/each}
      </nav>
      <a
        class="text"
        href={'/rank?mode=' + data.mode}
        aria-label="完整榜单"
        data-sveltekit-preload-code="viewport"
      >
        <span>完整榜单</span><Arrow size={17} />
      </a>
    </div>
  </div>
  {#if !first}
    <div class="feed-skeleton" role="status" aria-busy="true" aria-label="正在加载作品">
      {#each Array(8) as _, i (i)}
        <div class="card-skeleton"></div>
      {/each}
    </div>
  {:else}
    {#key first}
      <Feed bind:this={feed} initial={first} ranked route="illust/rank" params={{ mode: data.mode }} />
    {/key}
  {/if}
</div>

<style>
  .hero-skeleton {
    margin-top: 24px;
    height: clamp(290px, 23.2vw, 402px);
    border-radius: var(--a-radius-xl);
    background: var(--soft);
  }
  .filters {
    display: flex;
    align-items: center;
    gap: 24px;
  }
  @media (max-width: 680px) {
    .hero-skeleton {
      height: 240px;
      margin-top: 14px;
      border-radius: var(--a-radius-lg);
    }
    .filters {
      gap: 7px;
    }
    .text span,
    .headline small {
      display: none;
    }
    .seg > a {
      padding-inline: 10px;
    }
    .text {
      width: 24px;
    }
  }
  @media (max-width: 350px) {
    .text {
      display: none;
    }
  }
</style>
