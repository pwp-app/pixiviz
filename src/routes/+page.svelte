<script lang="ts">
  import Arrow from '@lucide/svelte/icons/arrow-up-right';
  import { snapshot } from '$app/navigation';
  import type { PageProps } from './$types';
  import { dateString } from '#lib/links.ts';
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
</script>

<svelte:head>
  <title>发现插画 | Pixiviz</title>
  <meta name="description" content="浏览 Pixiv 插画榜单，发现喜欢的作品与画师，收藏和同步你的画廊。" />
  <meta property="og:title" content="发现插画 | Pixiviz" />
  {#if data.slides[0]}<meta
      property="og:image"
      content={data.slides[0].src.replace('https://i.pximg.net/', '/image/')}
    />{/if}
</svelte:head>
<div class="wrap">
  {#if !data.slides.length}<h1 class="sr-only">发现插画</h1>{/if}
  <Feature items={data.slides} />
  <div class="heading">
    <div class="headline">
      <h2>{data.mode === 'day' ? '今日热门' : data.mode === 'week' ? '本周热门' : '本月热门'}</h2>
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
