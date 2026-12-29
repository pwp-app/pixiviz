<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { explain } from '#lib/client/errors.ts';
  import { Button } from '@any-design/anyui/svelte';
  import Telescope from '@lucide/svelte/icons/telescope';
  let {
    title,
    message,
    reason,
    home = false,
    retry,
    children,
    icon: Icon = Telescope,
  }: {
    title?: string;
    message?: string;
    reason?: string | null;
    home?: boolean;
    retry?: () => void;
    children?: Snippet;
    icon?: typeof Telescope;
  } = $props();
  let busy = $state(false);
  let empty: HTMLDivElement;
  onMount(() => {
    // Keep the entire message and its actions centred in the viewport.
    // The heading, filters and optional status banner have variable height.
    const place = () => {
      const start = Math.round(empty.getBoundingClientRect().top + window.scrollY);
      empty.style.setProperty('--above-empty', Math.max(0, start) + 'px');
    };
    place();
    const sizes = new ResizeObserver(place);
    if (empty.parentElement) sizes.observe(empty.parentElement);
    for (const node of document.querySelectorAll('header.wrap,aside.banner')) sizes.observe(node);
    window.addEventListener('resize', place);
    return () => {
      sizes.disconnect();
      window.removeEventListener('resize', place);
    };
  });
  async function reload() {
    busy = true;
    try {
      if (retry) await retry();
      else await invalidateAll();
    } finally {
      busy = false;
    }
  }
</script>

<div class="empty" bind:this={empty}>
  <div class="message">
    <Icon size={44} strokeWidth={1.55} />
    <h2>{title || (reason ? '暂时无法展示' : '没有找到作品')}</h2>
    {#if reason || message}<p class="muted">
        {reason ? explain(reason, '暂时无法取得数据，请稍后再试。') : message}
      </p>{/if}
    {#if reason && !['filtered', 'not_found', 'artist_search_requires_auth', 'invalid_parameters', 'search_disabled'].includes(reason)}
      <Button onClick={reload} disabled={busy}>{busy ? '正在重试…' : '重新加载'}</Button>
    {:else if home}<a class="btn" href="/">回到发现</a>{/if}
    {@render children?.()}
  </div>
</div>

<style>
  .empty {
    min-height: calc(100dvh - 2 * var(--above-empty, calc(var(--header) + 90px)));
    padding: clamp(24px, 4svh, 54px) 16px;
    display: grid;
    place-items: center;
  }
  .message {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 13px;
  }
  .empty :global(svg) {
    margin-bottom: 5px;
    filter: drop-shadow(var(--icon-shadow));
    color: var(--muted);
  }
  h2 {
    font-size: 21px;
  }
  p {
    max-width: 32em;
    text-wrap: balance;
    line-height: 1.8;
  }
</style>
