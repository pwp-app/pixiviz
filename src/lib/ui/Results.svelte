<script lang="ts">
  import { goto } from '$app/navigation';
  import { navigating } from '$app/state';
  import Picker from './Picker.svelte';
  import Search from './Search.svelte';
  let {
    keyword,
    artist = false,
    target = '',
  }: { keyword: string; artist?: boolean; target?: string } = $props();
  let slug = $derived(encodeURIComponent(keyword));
  let pendingArtist = $derived.by(() => {
    const pathname = navigating.to?.url.pathname;
    if (pathname?.startsWith('/usearch/')) return true;
    if (pathname?.startsWith('/search/')) return false;
    return null;
  });
</script>

<div class="mobile"><Search mobile /></div>
<div class="heading">
  <h1>{keyword}</h1>
  <nav class="seg" aria-label="搜索类别" data-sveltekit-preload-code="viewport">
    <a
      href={'/search/' + slug}
      class={{
        pending: pendingArtist === false && artist,
        leaving: pendingArtist === true && !artist,
      }}
      aria-current={!artist ? 'page' : undefined}
    >
      作品
    </a>
    <a
      href={'/usearch/' + slug}
      class={{
        pending: pendingArtist === true && !artist,
        leaving: pendingArtist === false && artist,
      }}
      aria-current={artist ? 'page' : undefined}
    >
      画师
    </a>
  </nav>
</div>
{#if !artist}
  <div class="mode">
    搜索范围
    <Picker
      label="搜索范围"
      value={target}
      width="146px"
      items={[
        { value: 'text', text: '标题和简介' },
        { value: 'tag', text: '部分标签' },
        { value: 'exact', text: '完整标签' },
      ]}
      onchange={(choice) => goto('/search/' + slug + '?target=' + choice)}
    />
  </div>
{/if}

<style>
  h1 {
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .mode {
    display: flex;
    align-items: center;
    margin-bottom: 20px;
    font-size: 14px;
    gap: 9px;
    color: var(--muted);
  }
  .mobile {
    display: none;
    margin-top: 16px;
  }
  @media (max-width: 940px) {
    .mobile {
      display: block;
    }
  }
</style>
