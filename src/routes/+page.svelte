<script lang="ts">
  import Arrow from '@lucide/svelte/icons/arrow-up-right';
  import { snapshot } from '$app/navigation';
  import type { PageProps } from './$types';
  import { dateString } from '#lib/links.ts';
  import { discovery, siteDescription } from '#lib/seo.ts';
  import Seo from '#lib/ui/Seo.svelte';
  import Feature from '#lib/ui/Feature.svelte';
  import Feed from '#lib/ui/Feed.svelte';

  let { data }: PageProps = $props();
  let feed = $state<Feed>();
  snapshot({
    id: 'home-feed',
    capture: () => feed?.capture(),
    restore: (value) => feed?.restore(value),
  });
  const periods = { day: '日榜', week: '周榜', month: '月榜' };
  const period = $derived(discovery[data.mode]);
  const cover = $derived(data.slides.at(0) ?? data.first.value?.illusts.at(0));
  const artist = $derived(cover && ('artist' in cover ? cover.artist : cover.user.name));
</script>

<Seo
  card={'home/' + data.mode + (cover ? '/' + cover.id : '')}
  imageAlt={cover && period + ' · ' + artist + '《' + cover.title + '》'}
  title={'发现插画 · ' + period}
  description={data.mode === 'day'
    ? siteDescription
    : '浏览' + period + '插画，从精选作品认识画师，收藏喜欢的作品。'}
  ranking={data.first.value}
  path={data.mode === 'day' ? '/' : '/?mode=' + data.mode}
/>
<div class="wrap">
  {#if !data.slides.length}<h1 class="sr-only">发现插画</h1>{/if}
  <Feature items={data.slides} />
  <div class="heading">
    <div class="headline">
      <h2>{period}</h2>
      {#if data.first.value?.local_only}<small>本地备选</small>{/if}
      {#if data.first.value?.date}<small>{dateString(data.first.value.date, false)}</small>{/if}
    </div>
    <div class="filters">
      <nav class="seg" aria-label="榜单时段">
        {#each Object.entries(periods) as [key, name] (key)}
          <a
            href={key === 'day' ? '/' : '/?mode=' + key}
            aria-current={key === data.mode ? 'page' : undefined}
            data-sveltekit-reset="false"
          >
            {name}
          </a>
        {/each}
      </nav>
      <a class="text" href={'/rank?mode=' + data.mode} aria-label="完整榜单">
        <span>完整榜单</span><Arrow size={17} />
      </a>
    </div>
  </div>
  {#key data.first}
    <Feed bind:this={feed} initial={data.first} ranked route="illust/rank" params={{ mode: data.mode }} />
  {/key}
</div>

<style>
  .filters {
    display: flex;
    align-items: center;
    gap: 24px;
  }
  @media (max-width: 680px) {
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
