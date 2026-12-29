<script lang="ts">
  import { page } from '$app/state';
  import { proxyPaths } from '#core/images.ts';
  import Detail from '#lib/ui/Detail.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let item = $derived(data.detail.value?.illust);
  let preview = $derived(item && proxyPaths(item.image_urls.large, data.boot.directory.services.images)[0]);
  let title = $derived(item ? item.title + ' / ' + item.user.name : '作品详情');
  let description = $derived(item ? item.caption.slice(0, 140) || '插画作者为 ' + item.user.name : '');
</script>

<svelte:head>
  <title>{title} | Pixiviz</title>
  {#if item}
    <meta property="og:title" content={title} />
    {#if preview}<meta property="og:image" content={new URL(preview, page.url.origin).href} />{/if}
    <meta property="og:description" content={description} />
    <meta property="og:url" content={page.url.origin + '/pic/' + item.id} />
    <meta name="description" content={description} />
    <link rel="canonical" href={page.url.origin + '/pic/' + item.id} />
  {:else}<meta name="robots" content="noindex" />{/if}
</svelte:head>
{#if item}
  {#key item.id}
    <Detail {item} start={data.page} mobileDownload={data.mobileDownload} />
  {/key}
{:else}
  <a class="back btn" href="/">返回发现</a>
  <h1 class="sr-only">作品详情</h1>
  <Empty reason={data.detail.error} home />
{/if}

<style>
  .back {
    margin: 20px;
  }
</style>
