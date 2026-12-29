<script lang="ts">
  import Broken from '@lucide/svelte/icons/image-off';
  import { proxyPaths } from '#core/images.ts';
  import { context } from '#lib/client/site.svelte.ts';

  let {
    src,
    alt = '',
    priority = false,
    eager = false,
    defer = false,
    fit = 'cover',
    local = false,
    avatar = '',
    position = 'center',
    fallback = '',
    onfail,
  }: {
    src: string;
    alt?: string;
    priority?: boolean;
    eager?: boolean;
    defer?: boolean;
    fit?: 'cover' | 'contain';
    local?: boolean;
    avatar?: string;
    position?: string;
    fallback?: string;
    onfail?: () => void;
  } = $props();
  const app = context();
  let paths = $derived(
    local ? [src] : [...new Set([...proxyPaths(src, app.images), ...proxyPaths(fallback, app.images)])],
  );
  let failed = $state.raw<string[]>([]);
  let current = $derived(paths.find((path) => !failed.includes(path)));
  function next(path: string) {
    if (failed.includes(path)) return;
    failed = [...failed, path];
    if (!current) onfail?.();
  }
  function check(img: HTMLImageElement, path: string) {
    if (img.complete && !img.naturalWidth) next(path);
  }
</script>

{#if current}
  {#if defer}
    <noscript>
      <img
        src={current}
        {alt}
        loading="lazy"
        decoding="async"
        style:object-fit={fit}
        style:object-position={position}
        referrerpolicy="no-referrer"
      />
    </noscript>
  {:else}
    {#key current}
      {const path = $derived(current)}
      <img
        {alt}
        loading={priority || eager ? 'eager' : 'lazy'}
        decoding="async"
        fetchpriority={priority ? 'high' : 'auto'}
        style:object-fit={fit}
        style:object-position={position}
        referrerpolicy="no-referrer"
        src={path}
        {@attach (img) => check(img, path)}
        onerror={() => next(path)}
      />
    {/key}
  {/if}
{:else if avatar}
  <span aria-hidden="true">{Array.from(avatar)[0]}</span>
{:else}
  <span role="img" aria-label={alt || '无法加载图片'}><Broken size={21} /></span>
{/if}

<style>
  img,
  span {
    display: block;
    width: 100%;
    height: 100%;
  }
  span {
    display: grid;
    place-items: center;
    color: var(--muted);
    background: var(--soft);
    font-weight: 650;
  }
</style>
