<script lang="ts">
  import Broken from '@lucide/svelte/icons/image-off';
  import { untrack } from 'svelte';
  import { proxyPaths } from '#core/images.ts';
  import { nodes, terminal } from '#lib/client/nodes.ts';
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
  const choice = $derived(app.choices.images);
  let failed = $state.raw<string[]>([]);
  let denied = $state('');
  let current = $derived.by(() => {
    const available = (path: string) => !failed.includes(path);
    if (local) return available(src) ? src : undefined;
    if (src && denied === src) return;
    // Sample the latest ranking on reveal, error or explicit user choice.
    // A periodic directory refresh must not restart in-flight or loaded images.
    const origins = defer
      ? app.images
      : nodes(
          untrack(() => app.config),
          'images',
          choice,
        );
    return proxyPaths(src, origins).find(available) ?? proxyPaths(fallback, origins).find(available);
  });
  function next(path: string) {
    if (failed.includes(path)) return;
    // Image errors can be opaque across origins. Never treat them as a
    // node-wide outage. Stop on an explicit refusal when the status is visible.
    const resource = performance.getEntriesByName(new URL(path, location.href).href, 'resource').at(-1) as
      PerformanceResourceTiming | undefined;
    if (terminal(resource?.responseStatus ?? 0)) denied = src;
    failed = [...failed, path];
    if (!current) onfail?.();
  }
  function observe(img: HTMLImageElement, path: string) {
    // A declarative onerror emits inline SSR code, blocked by script-src-attr.
    // Also handle errors that occurred before hydration installed the listener.
    const error = () => next(path);
    img.addEventListener('error', error);
    if (img.complete && !img.naturalWidth) error();
    return () => img.removeEventListener('error', error);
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
        {@attach (img) => observe(img, path)}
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
