<script lang="ts">
  import Seo from '#lib/ui/Seo.svelte';
  import { shareText, snippet } from '#lib/seo.ts';
  import { proxyPaths } from '#core/images.ts';
  import Detail from '#lib/ui/Detail.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let item = $derived(data.detail.value?.illust);
  const title = $derived(item ? shareText(item.title, '作品 #' + item.id) : '');
  const artist = $derived(item ? shareText(item.user.name, '画师 ' + item.user.id) : '');
  let preview = $derived(item && proxyPaths(item.image_urls.large, data.boot.directory.services.images)[0]);
  const kinds = { illust: '插画', manga: '漫画', ugoira: '动图' };
</script>

{#if item}
  <Seo
    card={'pic/' + item.id}
    path={'/pic/' + item.id}
    title={snippet(title, 48) + ' / ' + snippet(artist, 28)}
    description={artist +
      ' 的' +
      kinds[item.type] +
      '《' +
      title +
      '》。' +
      shareText(item.caption, '查看作品标签、相关插画与画师主页。')}
    alternateImage={preview}
  />
  {#key item.id}
    <Detail {item} start={data.page} mobileDownload={data.mobileDownload} />
  {/key}
{:else}
  <Seo card="artwork" description="这件作品暂时无法展示。" />
  <a class="back btn" href="/">返回发现</a>
  <h1 class="sr-only">作品详情</h1>
  <Empty reason={data.detail.error} home />
{/if}

<style>
  .back {
    margin: 20px;
  }
</style>
