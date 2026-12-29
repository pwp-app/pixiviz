<script lang="ts">
  import { onDestroy } from 'svelte';
  import { snapshot } from '$app/navigation';
  import type { Users } from '#core/contracts.ts';
  import { authors as searches } from '#lib/client/back.ts';
  import { call } from '#lib/api.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import Results from '#lib/ui/Results.svelte';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Picture from '#lib/ui/Picture.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
  const app = context();
  let pages = $state.raw<Users[]>([]);
  let source = $derived([...(data.first.value ? [data.first.value] : []), ...pages]);
  let authors = $derived([
    ...new Map(source.flatMap((p) => p.user_previews).map((v) => [v.user.id, v])).values(),
  ]);
  let loading = $state(false);
  let target = $state<HTMLButtonElement>();
  let error = $state('');
  let request: AbortController | undefined;
  let active = $state('');
  const reset = () => {
    request?.abort();
    pages = [];
    error = '';
    loading = false;
    active = data.keyword;
  };
  $effect(() => {
    if (active !== data.keyword) reset();
  });
  onDestroy(() => request?.abort());
  snapshot({
    id: 'usearch-feed',
    capture: () =>
      searches.save(
        { active, pages },
        pages.reduce((sum, page) => sum + page.user_previews.length, 0),
      ),
    restore: (key) => {
      const s = searches.take(key);
      if (s && !data.first.error && s.active === data.keyword) {
        active = s.active;
        pages = s.pages;
      }
    },
  });
  async function next() {
    if (loading) return;
    loading = true;
    error = '';
    const current = (request = new AbortController());
    try {
      const batch = await call(
        fetch,
        app.config,
        'user/search',
        { keyword: data.keyword, page: pages.length + 2 },
        current.signal,
      );
      if (batch.value) pages = [...pages, batch.value];
      else error = batch.error;
    } catch {
      if (!current.signal.aborted) error = 'unavailable';
    } finally {
      if (!current.signal.aborted) loading = false;
    }
  }
  $effect(() => {
    if (!target || error || loading || !app.online || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void next();
      },
      { rootMargin: '280px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  });
</script>

<svelte:head>
  <title>{data.first.error ? '画师搜索' : data.keyword + ' 相关画师'} | Pixiviz</title><meta
    name="robots"
    content="noindex"
  />
</svelte:head>
<div class="wrap">
  {#if data.first.error === 'filtered'}<h1 class="heading">画师搜索</h1>
  {:else}<Results keyword={data.keyword} artist />{/if}
  {#if data.first.value?.local_only}
    <p class="scope muted">当前按名称开头查找本站近期收录的画师。也可以直接输入画师 ID 或主页链接。</p>
  {/if}
  {#if data.first.error || !authors.length}
    <Empty reason={data.first.error} title="没有找到画师" message="试试其他关键词或画师 ID。" />
  {:else}
    <div class="artists">
      {#each authors as { user, illusts } (user.id)}
        <article>
          <a class="identity" href={'/artist/' + user.id}>
            <Avatar {user} size={58} />
            <div class="ellipsis">
              <h2 class="ellipsis">{user.name}</h2>
              <span class="muted">ID {user.id}</span>
            </div>
          </a>
          <div class="previews">
            {#each illusts as item (item.id)}
              <a href={'/pic/' + item.id} aria-label={item.title}>
                <Picture src={item.image_urls.medium} alt={item.title} />
              </a>
            {/each}
          </div>
        </article>
      {/each}
    </div>
    {#if source.at(-1)?.has_more && source.length < 100}
      <div class="more">
        <button class="btn" bind:this={target} disabled={loading} onclick={next}>
          {loading ? '加载中…' : error ? '重试' : '加载更多'}
        </button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .scope {
    margin-bottom: 20px;
    font-size: 14px;
  }
  .artists {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr));
    gap: var(--gap);
  }
  article {
    min-width: 0;
    padding: 18px;
    border-radius: var(--a-radius-lg);
    box-shadow: var(--card-shadow);
    background: var(--surface);
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .identity:hover h2 {
    color: var(--accent);
  }
  h2 {
    font-size: 18px;
    margin-bottom: 4px;
  }
  .previews {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .previews a {
    aspect-ratio: 1;
    box-shadow: var(--control-shadow);
    border-radius: var(--a-radius-sm);
    margin-top: 16px;
    overflow: hidden;
  }
  .more {
    text-align: center;
    margin-top: 24px;
  }
</style>
