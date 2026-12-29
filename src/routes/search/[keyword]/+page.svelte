<script lang="ts">
  import { snapshot } from '$app/navigation';
  import Results from '#lib/ui/Results.svelte';
  import Feed from '#lib/ui/Feed.svelte';
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
  let feed = $state<Feed>();
  snapshot({
    id: 'search-feed',
    capture: () => feed?.capture(),
    restore: (value) => feed?.restore(value),
  });
</script>

<svelte:head>
  <title>{data.first.error ? '作品搜索' : data.word + ' 的作品'} | Pixiviz</title><meta
    name="robots"
    content="noindex"
  />
</svelte:head>
<div class="wrap">
  {#if data.first.error === 'filtered'}<h1 class="heading">作品搜索</h1>
  {:else}<Results keyword={data.word} target={data.target} />{/if}
  {#key data.first}
    <Feed
      bind:this={feed}
      initial={data.first}
      priority
      route="illust/search"
      params={{ word: data.word, target: data.target }}
    />
  {/key}
</div>
