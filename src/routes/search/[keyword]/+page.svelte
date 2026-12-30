<script lang="ts">
  import Results from '#lib/ui/Results.svelte';
  import Seo from '#lib/ui/Seo.svelte';
  import Feed from '#lib/ui/Feed.svelte';
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
</script>

<Seo
  card="search"
  tabTitle={data.first.error ? undefined : data.keyword + ' 的作品'}
  description="按关键词或标签搜索插画，也可以直接输入作品 ID。"
/>
<div class="wrap">
  {#if data.first.error}<h1 class="heading">作品搜索</h1>
  {:else}<Results keyword={data.keyword} target={data.target} />{/if}
  {#key data.first}
    <Feed
      initial={data.first}
      priority
      route="illust/search"
      params={{ word: data.keyword, target: data.target }}
    />
  {/key}
</div>
