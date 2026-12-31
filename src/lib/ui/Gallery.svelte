<script lang="ts">
  import { browser } from '$app/env';
  import { navigating } from '$app/state';
  import { onMount } from 'svelte';
  import type { Tile } from '#lib/library.ts';
  import { proxyPaths } from '#core/images.ts';
  import { isApiCacheActive } from '#lib/client/api-cache.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { nearbyPreviews } from '#lib/client/previews.svelte.ts';
  import { createPlacements, ratio } from '#lib/masonry.ts';
  import Picture from './Picture.svelte';
  import Avatar from './Avatar.svelte';

  let {
    items,
    ranked = false,
    history = false,
    personal = false,
    folder,
    priority = false,
  }: {
    items: Tile[];
    ranked?: boolean;
    history?: boolean;
    personal?: boolean;
    folder?: string;
    priority?: boolean;
  } = $props();
  const app = context();
  const place = createPlacements();
  const stageFirstFrame =
    browser &&
    isApiCacheActive() &&
    window.innerWidth <= 680 &&
    navigating.type !== 'popstate' &&
    !location.pathname.startsWith('/pic/');
  let frameCap = $state(stageFirstFrame ? 12 : Infinity);
  if (stageFirstFrame) {
    onMount(() => {
      const frame = requestAnimationFrame(() => {
        frameCap = Infinity;
      });
      return () => cancelAnimationFrame(frame);
    });
  }
  let displayed = $derived(personal || history ? items : items.filter((item) => !app.isBlocked(item.id)));
  let rendered = $derived(displayed.length > frameCap ? displayed.slice(0, frameCap) : displayed);
  let layout = $derived(place(rendered));
  let savedIds = $derived(
    folder ? new Set(app.user.library.folders[folder]?.map((entry) => entry.id)) : app.user.ids,
  );

  const { visible, revealNearby } = nearbyPreviews();

  function label(item: Tile) {
    const text = ['查看作品 ' + item.title];
    if (ranked && item.rank) text.push('第 ' + item.rank + ' 名');
    if (item.type === 'ugoira') text.push('动图');
    else if (item.page_count > 1) text.push(item.page_count + ' 页');
    return text.join('，');
  }

  function forget(id: number) {
    void app.user.edit({ kind: 'forget', id }).catch(() => app.notify('未能移除记录'));
  }

  const prefetched = new Set<string>();
  function warmDetailImage(event: PointerEvent, item: Tile) {
    if (event.button !== 0 || !app.online) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const path = proxyPaths(item.image_urls.large, app.images)[0];
    if (!path || prefetched.has(path)) return;
    if (prefetched.size >= 32) {
      const oldest = prefetched.values().next().value;
      if (oldest) prefetched.delete(oldest);
    }
    prefetched.add(path);
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.src = path;
  }
</script>

<div class="gallery">
  <div class="grid">
    {#each rendered as item, index (item.id)}
      {const saved = $derived(savedIds.has(item.id))}
      {const defer = $derived(index >= 6 && !visible[item.id])}
      <article style={layout[index]} data-preview={item.id} {@attach index >= 6 ? revealNearby : undefined}>
        <div class="art" data-art-id={item.id} style:aspect-ratio={'1 / ' + ratio(item)}>
          <a
            class="preview"
            href={'/pic/' + item.id}
            aria-label={label(item)}
            onpointerdown={(event) => warmDetailImage(event, item)}
          >
            <Picture
              src={item.image_urls.medium}
              fallback={item.image_urls.large}
              alt={item.title}
              position={item.height / item.width > 2.45 ? 'center top' : 'center'}
              priority={priority && index === 0}
              eager={index < 5}
              blurhash={item.image_urls.blurhash}
              {defer}
            />
            {#if ranked && item.rank}<span class="rank" aria-hidden="true">{item.rank}</span>{/if}
            {#if item.type === 'ugoira'}<span class="badge" aria-hidden="true">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path
                    d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"
                  />
                </svg>
                动图
              </span>
            {:else if item.page_count > 1}<span class="badge" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path
                    d="M13 13.74a2 2 0 0 1-2 0L2.5 8.87a1 1 0 0 1 0-1.74L11 2.26a2 2 0 0 1 2 0l8.5 4.87a1 1 0 0 1 0 1.74z"
                  />
                  <path
                    d="m20 14.285 1.5.845a1 1 0 0 1 0 1.74L13 21.74a2 2 0 0 1-2 0l-8.5-4.87a1 1 0 0 1 0-1.74l1.5-.845"
                  />
                </svg>{item.page_count}
              </span>{/if}
          </a>
          {#if history}<button
              class="remove"
              aria-label={'移除 ' + item.title}
              onclick={() => forget(item.id)}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>{/if}
        </div>
        <div class="info">
          <a
            class="ellipsis title"
            href={'/pic/' + item.id}
            title={item.title}
            onpointerdown={(event) => warmDetailImage(event, item)}
          >
            {item.title}
          </a>
          {#if item.user.id}
            <a class="author" href={'/artist/' + item.user.id}>
              <Avatar user={item.user} size={20} {defer} />
              <span class="ellipsis">{item.user.name}</span>
            </a>
          {:else}<small class="muted">{item.user.name}</small>{/if}
          <button
            class={['favorite', { saved }]}
            aria-label={(saved ? '取消收藏 ' : '收藏 ') + item.title}
            title={saved ? '取消收藏' : '收藏'}
            aria-pressed={!!saved}
            onclick={() => app.user.toggle(item, folder)}
          >
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill={saved ? 'currentColor' : 'none'}
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"
              />
            </svg>
          </button>
        </div>
      </article>
    {/each}
  </div>
</div>

<style>
  .gallery {
    container: masonry / inline-size;
  }
  .grid {
    --meta: 61px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(40%, 210px), 1fr));
    gap: 24px 17px;
    align-items: start;
  }
  article {
    min-width: 0;
    contain: layout style;
  }
  @supports (width: 1cqw) {
    .grid {
      --cols: 2;
      --space: 12px;
      --meta: 53px;
      --vertical: 16px;
      --stride: calc(var(--meta) + var(--vertical));
      --tile: calc((100cqw - (var(--cols) - 1) * var(--space)) / var(--cols));
      grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
      gap: 0 var(--space);
      padding-bottom: var(--vertical);
    }
    article {
      --x: var(--x2);
      --y: var(--y2);
      --n: var(--n2);
      grid-row: 1;
      grid-column: var(--x);
      margin-block-start: calc(var(--y) * var(--tile) + var(--n) * var(--stride));
    }
    @container masonry (min-width: 615px) {
      .grid {
        --cols: 3;
        --space: 17px;
        --meta: 61px;
        --vertical: 24px;
      }
      article {
        --x: var(--x3);
        --y: var(--y3);
        --n: var(--n3);
      }
    }
    @container masonry (min-width: 875px) {
      .grid {
        --cols: 4;
      }
      article {
        --x: var(--x4);
        --y: var(--y4);
        --n: var(--n4);
      }
    }
    @container masonry (min-width: 1000px) {
      .grid {
        --space: 22px;
      }
    }
    @container masonry (min-width: 1160px) {
      .grid {
        --cols: 5;
      }
      article {
        --x: var(--x5);
        --y: var(--y5);
        --n: var(--n5);
      }
    }
    @container masonry (min-width: 1520px) {
      .grid {
        --cols: 6;
      }
      article {
        --x: var(--x6);
        --y: var(--y6);
        --n: var(--n6);
      }
    }
  }
  .art,
  .preview {
    border-radius: var(--a-radius);
    position: relative;
    background: var(--soft);
  }
  .art {
    box-shadow: var(--card-shadow);
    transition:
      transform 0.22s,
      box-shadow 0.22s;
  }
  @media (hover: hover) {
    .art:has(.preview:hover) {
      box-shadow: var(--cover-shadow);
      transform: translateY(-2px);
    }
  }
  .preview {
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
    contain: layout style paint;
  }
  .preview :global(img) {
    transition:
      transform 0.4s var(--a-ease-soft),
      opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .preview:hover :global(img) {
    transform: scale(1.045);
  }
  .rank,
  .badge,
  .remove {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    top: 10px;
    border-radius: 8px;
    height: 24px;
    background: #141722a8;
    box-shadow: 0 1px 4px #08091826;
    text-shadow: 0 1px 3px #0003;
    color: #fff;
    padding: 0 7px;
    font:
      600 12px/1 system-ui,
      sans-serif;
    backdrop-filter: blur(10px);
  }
  .rank {
    left: 10px;
    min-width: 25px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .badge {
    right: 10px;
  }
  .remove {
    left: 8px;
    top: 8px;
    width: 32px;
    height: 32px;
    border-radius: 50%;
  }
  .remove:hover {
    background: #161619;
  }
  .info {
    padding: 10px 34px 0 1px;
    height: var(--meta);
    position: relative;
  }
  .title {
    font-size: 15px;
    font-weight: 620;
    text-shadow: var(--caption-shadow);
    line-height: 22px;
  }
  .author {
    display: flex;
    width: fit-content;
    max-width: 100%;
    align-items: center;
    margin-top: 6px;
    gap: 7px;
    font-size: 13px;
    color: var(--muted);
    line-height: 20px;
  }
  .author:hover,
  .title:hover {
    color: var(--accent);
  }
  .favorite {
    position: absolute;
    top: 3px;
    right: -7px;
    width: 36px;
    height: 36px;
    color: var(--dim);
    border-radius: 50%;
    display: grid;
    place-items: center;
  }
  .favorite :global(svg) {
    filter: drop-shadow(var(--icon-shadow));
  }
  .favorite:hover {
    background: var(--tint);
    color: var(--accent);
  }
  .favorite.saved {
    color: var(--rose);
  }
  @container masonry (width < 615px) {
    .art,
    .preview {
      border-radius: var(--a-radius-sm);
    }
    .info {
      padding: 7px 27px 0 0;
    }
    .title {
      font-size: 14px;
    }
    .favorite {
      top: 0;
      right: -7px;
      width: 32px;
    }
    .author {
      font-size: 12px;
      gap: 5px;
      margin-top: 3px;
    }
    .badge,
    .rank {
      height: 21px;
      top: 6px;
      font-size: 11px;
      border-radius: 6px;
      background: #141722cf;
      backdrop-filter: none;
    }
    .remove {
      background: #141722cf;
      backdrop-filter: none;
    }
    .badge {
      right: 6px;
    }
    .rank {
      min-width: 22px;
      left: 6px;
    }
    .author {
      --avatar-size: 17px;
    }
  }
</style>
