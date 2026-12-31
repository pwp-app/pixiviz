<script lang="ts">
  import { browser } from '$app/env';
  import Broken from '@lucide/svelte/icons/image-off';
  import { untrack } from 'svelte';
  import { artworkId, imagePath, proxyPaths } from '#core/images.ts';
  import { probeImageDenial } from '#lib/client/api-cache.ts';
  import {
    forgetPreview,
    isDecodedUrl,
    previewKey,
    rememberDecodedUrl,
    rememberPreview,
    showPreview,
  } from '#lib/client/image-preview.ts';
  import { nodes, terminal } from '#lib/client/nodes.ts';
  import { context } from '#lib/client/site.svelte.ts';

  let {
    src,
    alt = '',
    priority = false,
    eager = false,
    defer = false,
    blurhash,
    stageAspect,
    fit = 'cover',
    local = false,
    avatar = '',
    position = 'center',
    fallback = '',
    onload,
    onfail,
  }: {
    src: string;
    alt?: string;
    priority?: boolean;
    eager?: boolean;
    defer?: boolean;
    blurhash?: string;
    stageAspect?: number;
    fit?: 'cover' | 'contain';
    local?: boolean;
    avatar?: string;
    position?: string;
    fallback?: string;
    onload?: () => void;
    onfail?: () => void;
  } = $props();
  const app = context();
  const choice = $derived(app.choices.images);
  const key = $derived(local || avatar ? '' : previewKey(src));
  const preview = $derived(key && !app.isBlocked(artworkId(imagePath(src))) ? key : '');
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
    const resolved = new URL(path, location.href);
    const resource = performance.getEntriesByName(resolved.href, 'resource').at(-1) as
      PerformanceResourceTiming | undefined;
    const status = resource?.responseStatus ?? 0;
    if (terminal(status)) {
      denied = src;
      forgetPreview(key);
    }
    if (
      !local &&
      !avatar &&
      (status === 0 || status === 403 || status === 404 || status === 410) &&
      resolved.origin === location.origin &&
      navigator.onLine
    ) {
      const id = artworkId(imagePath(src));
      if (id) void probeImageDenial(resolved.pathname, id);
    }
    failed = [...failed, path];
    if (!current) onfail?.();
  }
  function observe(img: HTMLImageElement, path: string) {
    // A declarative onerror emits inline SSR code, blocked by script-src-attr.
    // Also handle errors that occurred before hydration installed the listener.
    const resolved = img.currentSrc || img.src;
    const seen = isDecodedUrl(resolved);
    if (!img.classList.contains('loaded') && seen && img.complete && img.naturalWidth > 0) {
      img.classList.add('instant', 'loaded');
    }
    const loaded = img.classList.contains('loaded');
    let clear = preview && !loaded ? showPreview(img, preview, blurhash, stageAspect) : undefined;
    const ready = () => {
      if (seen) img.classList.add('instant');
      rememberDecodedUrl(img.currentSrc || img.src);
      clear?.(true);
      clear = undefined;
      rememberPreview(preview, img, blurhash);
      onload?.();
    };
    const error = () => next(path);
    if (loaded) ready();
    else if (img.complete && !img.naturalWidth) error();
    else {
      img.addEventListener('pixiviz:decoded', ready, { once: true });
      img.addEventListener('error', error, { once: true });
    }
    return () => {
      clear?.();
      img.removeEventListener('pixiviz:decoded', ready);
      img.removeEventListener('error', error);
    };
  }
</script>

{#if defer && src && denied !== src && !failed.length}
  <noscript>
    <img
      src={browser ? undefined : current}
      {alt}
      loading="lazy"
      decoding="async"
      style:object-fit={fit}
      style:object-position={position}
      referrerpolicy="no-referrer"
      crossorigin={local ? undefined : 'anonymous'}
    />
  </noscript>
{:else if current}
  {#if defer}
    <noscript>
      <img
        src={browser ? undefined : current}
        {alt}
        loading="lazy"
        decoding="async"
        style:object-fit={fit}
        style:object-position={position}
        referrerpolicy="no-referrer"
        crossorigin={local ? undefined : 'anonymous'}
      />
    </noscript>
  {:else}
    {#key current}
      {const path = $derived(current)}
      <span class={['picture', { artwork: !!key && fit === 'cover' }]}>
        <img
          class="fade"
          {alt}
          loading={priority || eager ? 'eager' : 'lazy'}
          decoding="async"
          fetchpriority={priority ? 'high' : undefined}
          style:object-fit={fit}
          style:object-position={position}
          referrerpolicy="no-referrer"
          crossorigin={local ? undefined : 'anonymous'}
          src={path}
          {@attach (img) => observe(img, path)}
        />
        {#if stageAspect}<span class="loader" aria-hidden="true"></span>{/if}
      </span>
    {/key}
  {/if}
{:else if avatar}
  <span class="fallback" aria-hidden="true">{Array.from(avatar)[0]}</span>
{:else}
  <span class="fallback" role="img" aria-label={alt || '无法加载图片'}><Broken size={21} /></span>
{/if}

<style>
  img,
  .picture,
  .picture :global(canvas),
  .fallback {
    display: block;
    width: 100%;
    height: 100%;
  }
  .picture,
  .picture img {
    position: relative;
  }
  .picture :global(canvas) {
    position: absolute;
    inset: 0;
    pointer-events: none;
    transition: opacity 0.16s ease 0.12s;
  }
  .picture:has(img:global(.loaded)) :global(canvas) {
    opacity: 0;
  }
  :global(html.js) .artwork:has(img:not(:global(.loaded))) {
    background:
      radial-gradient(ellipse at 20% 15%, var(--tint), transparent 70%),
      radial-gradient(ellipse at 85% 90%, var(--line), transparent 65%), var(--soft);
  }
  .loader {
    display: none;
  }
  :global(html.js) img:not(:global(.loaded)) + .loader {
    display: grid;
    place-items: center;
    position: absolute;
    inset: 0;
    margin: auto;
    width: 46px;
    height: 46px;
    background: #17192499;
    box-shadow: var(--overlay-shadow);
    border-radius: 50%;
    pointer-events: none;
    animation: appear 0.16s 0.14s backwards;
  }
  .loader::after {
    content: '';
    width: 22px;
    height: 22px;
    border: 2.5px solid #ffffff54;
    border-top-color: white;
    border-right-color: white;
    border-radius: 50%;
    animation: spin 0.85s linear infinite;
  }
  .fallback {
    display: grid;
    place-items: center;
    color: var(--muted);
    background: var(--soft);
    font-weight: 650;
  }
</style>
