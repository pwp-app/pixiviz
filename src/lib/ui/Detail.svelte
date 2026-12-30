<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { Tag } from '@any-design/anyui/svelte';
  import Left from '@lucide/svelte/icons/chevron-left';
  import Right from '@lucide/svelte/icons/chevron-right';
  import Back from '@lucide/svelte/icons/arrow-left';
  import Home from '@lucide/svelte/icons/house';
  import Heart from '@lucide/svelte/icons/heart';
  import ShareIcon from '@lucide/svelte/icons/share-2';
  import Folder from '@lucide/svelte/icons/folder-plus';
  import Qr from '@lucide/svelte/icons/qr-code';
  import Copy from '@lucide/svelte/icons/copy';
  import Download from '@lucide/svelte/icons/arrow-down-to-line';
  import Expand from '@lucide/svelte/icons/maximize-2';
  import Chart from '@lucide/svelte/icons/chart-no-axes-column';
  import Link from '@lucide/svelte/icons/external-link';
  import Eye from '@lucide/svelte/icons/eye';
  import Bookmark from '@lucide/svelte/icons/bookmark';
  import Settings from '@lucide/svelte/icons/settings-2';
  import type { Artwork } from '#core/contracts.ts';
  import { dateString, numberText } from '#lib/links.ts';
  import { pages, filename, download, bundle, asPNG } from '#lib/client/media.ts';
  import { explain } from '#lib/client/errors.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import Avatar from './Avatar.svelte';
  import Picture from './Picture.svelte';
  import Description from './Description.svelte';
  import Related from './Related.svelte';
  import Viewer from './Viewer.svelte';
  import Share from './Share.svelte';
  import Folders from './Folders.svelte';
  import Animation from './Animation.svelte';

  let { item, start, mobileDownload }: { item: Artwork; start: number; mobileDownload: boolean } = $props();
  const app = context();
  let list = $derived(pages(item));
  let index = $state(untrack(() => Math.max(0, Math.min(list.length - 1, Math.floor(start) - 1))));
  let image = $derived(list[index]);
  let blurhash = $derived(image.blurhash ?? (index === 0 ? item.image_urls.blurhash : undefined));
  let width = $derived(item.meta_pages[index]?.width || item.width);
  let height = $derived(item.meta_pages[index]?.height || item.height);
  let ratio = $derived(width / height);
  let favorite = $derived(app.user.ids.has(item.id));
  let canvasHeight = $state(0);
  let modal = $state<'zoom' | 'share' | 'qr' | 'folders'>();
  let zoomed = $derived(!!page.state.zoom || modal === 'zoom');
  let viewport = $state(1200);
  let compact = $derived(viewport > 900);
  let menu = $state<{ x: number; y: number }>();
  let copying = $state(false);
  let frame = $state('');
  let retry = $state(0);
  let failed = $state(false);
  let swipe: Touch | undefined;
  let moved = false;
  const controller = new AbortController();

  function openZoom() {
    modal = undefined;
    void goto(page.url.href, { state: { zoom: true }, shallow: true }).catch(() => {
      modal = 'zoom';
    });
  }
  function close() {
    modal = undefined;
    if (page.state.zoom) history.back();
  }
  function previous() {
    if (app.historyDepth > 0) history.back();
    else void goto('/');
  }
  function turn(to: number) {
    if (to < 0 || to >= list.length || to === index) return;
    failed = false;
    index = to;
    if (!zoomed && !modal && scrollY > innerHeight / 2) window.scrollTo(0, 0);
  }
  function current() {
    const url = image.original;
    if (!url) return;
    const name = filename(item, app.templates, index);
    app.downloads.add(name, (signal, progress) => download(url, app.files, signal, progress));
    menu = undefined;
  }
  function all() {
    const work = item;
    const prefs = { ...app.templates };
    app.downloads.add(filename(item, prefs, 0, 'zip'), (signal, progress) =>
      bundle(work, prefs, app.files, signal, progress),
    );
  }
  async function copy() {
    if (copying) return;
    menu = undefined;
    copying = true;
    try {
      if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error('no_clipboard');
      const png = asPNG(image.original || image.large, app.files, controller.signal);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      app.notify('图片已复制');
    } catch (cause) {
      app.notify(explain(cause, explain('no_clipboard')));
    } finally {
      copying = false;
    }
  }
  function keys(event: KeyboardEvent) {
    if (
      zoomed ||
      modal ||
      app.panel ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      (event.target as HTMLElement)?.closest('input,textarea,select')
    )
      return;
    if (event.key === 'ArrowLeft') turn(index - 1);
    else if (event.key === 'ArrowRight') turn(index + 1);
    else if (event.key === 'Escape') {
      if (menu) menu = undefined;
      else previous();
    } else return;
    event.preventDefault();
  }
  function touchEnd(event: TouchEvent) {
    if (!swipe) return;
    const touch = event.changedTouches[0];
    const dx = swipe.clientX - touch.clientX;
    if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(swipe.clientY - touch.clientY) * 1.5) {
      moved = true;
      turn(index + Math.sign(dx));
    }
    swipe = undefined;
  }
  function actions(event: MouseEvent) {
    if (matchMedia('(pointer: coarse)').matches) return;
    event.preventDefault();
    menu = {
      x: Math.min(innerWidth - 165, Math.max(event.clientX, 8)),
      y: Math.min(innerHeight - 150, Math.max(event.clientY, 8)),
    };
  }
  onMount(() => {
    void app.user.view(item);
    return () => controller.abort();
  });
</script>

{#snippet saveActions()}
  <div class="save">
    {#if mobileDownload}<small>当前为第 {index + 1} 页，点按下方按钮保存原图。</small>{/if}
    <button class="btn primary big" disabled={!image.original} onclick={current}>
      <Download size={19} />{image.original ? (list.length > 1 ? '下载当前页' : '下载原图') : '原图不可用'}
    </button>
    {#if list.length > 1}
      <button class="btn big" onclick={all} disabled={list.some((entry) => !entry.original)}>
        打包下载 ZIP
      </button>
    {/if}
  </div>
{/snippet}

<svelte:window
  bind:innerWidth={viewport}
  onkeydown={keys}
  onclick={(event) => {
    if (!(event.target as HTMLElement)?.closest?.('.quick')) menu = undefined;
  }}
  onscroll={() => (menu = undefined)}
/>
<article class="detail" style:--aspect={ratio}>
  <div class="toolbar">
    <button class="btn" onclick={previous}><Back size={18} />返回</button>
    <a class="icon" aria-label="发现" title="发现" href="/"><Home size={19} /></a>
    <a class="icon" aria-label="排行榜" title="排行榜" href="/rank"><Chart size={20} /></a>
    <button class="icon" title="设置" aria-label="设置" onclick={() => (app.panel = 'settings')}>
      <Settings size={21} />
    </button>
  </div>
  <section class="canvas" bind:offsetHeight={canvasHeight}>
    <div class="stage" data-art-stage={item.id} style:aspect-ratio={ratio}>
      <button
        class="work"
        aria-label="放大查看作品"
        oncontextmenu={actions}
        onclick={() => {
          if (!moved) openZoom();
          moved = false;
        }}
        ontouchstart={(e) => {
          moved = false;
          swipe = e.touches.length === 1 ? e.touches[0] : undefined;
        }}
        ontouchend={touchEnd}
      >
        {#if frame}<img
            src={frame}
            alt={item.title}
            style="width:100%;height:100%;object-fit:contain"
          />{:else}
          {#key image.large + retry}
            <Picture
              src={image.large}
              fallback={image.medium}
              {blurhash}
              stageAspect={ratio}
              alt={item.title}
              priority
              fit="contain"
              onfail={() => (failed = true)}
            />
          {/key}
        {/if}
      </button>
      {#if failed}
        <button
          class="retry btn"
          onclick={() => {
            retry++;
            failed = false;
          }}
        >
          重新加载
        </button>
      {/if}
      <button class="expand icon" aria-label="大图模式" onclick={openZoom}>
        <Expand size={18} />
      </button>
      {#if list.length > 1}
        <div class="pager">
          <button class="icon" aria-label="上一页" disabled={!index} onclick={() => turn(index - 1)}>
            <Left size={20} />
          </button>
          <span aria-live="polite">{index + 1} / {list.length}</span>
          <button
            class="icon"
            aria-label="下一页"
            disabled={index + 1 === list.length}
            onclick={() => turn(index + 1)}
          >
            <Right size={20} />
          </button>
        </div>
      {/if}
    </div>
    {#if list.length > 1}
      <nav aria-label="作品分页">
        {#each list as page, i (i)}
          <button
            aria-label={'第 ' + (i + 1) + ' 页'}
            aria-current={i === index ? 'page' : undefined}
            onclick={() => turn(i)}
          >
            <Picture src={page.medium} fallback={page.large} blurhash={page.blurhash} />
          </button>
        {/each}
      </nav>
    {/if}
    {#if item.type === 'ugoira'}<Animation {item} bind:frame />{/if}
    {#if mobileDownload && !compact}
      <div class="handoff">{@render saveActions()}</div>
    {/if}
    <div class="meta">
      <div class="name">
        <h1>{item.title}</h1>
        <div class="tools">
          <button
            class={['icon', { favorite }]}
            aria-pressed={favorite}
            aria-label={favorite ? '取消收藏' : '收藏作品'}
            title="收藏"
            onclick={() => app.user.toggle(item)}
          >
            <Heart size={22} fill={favorite ? 'currentColor' : 'none'} />
          </button>
          <button class="icon" aria-label="选择收藏夹" title="选择收藏夹" onclick={() => (modal = 'folders')}>
            <Folder size={21} />
          </button>
          <button class="icon" aria-label="分享作品" title="分享" onclick={() => (modal = 'share')}>
            <ShareIcon size={20} />
          </button>
        </div>
      </div>
      <div class="stats">
        {#if item.total_view !== undefined}<span title="浏览">
            <Eye size={15} />{numberText(item.total_view)}
          </span>{/if}
        {#if item.total_bookmarks !== undefined}<span title="收藏">
            <Bookmark size={14} />{numberText(item.total_bookmarks)}
          </span>{/if}
        {#if item.total_likes !== undefined}<span title="喜欢">
            <Heart size={14} />{numberText(item.total_likes)}
          </span>{/if}
        <span>{width} × {height}</span>
        {#if dateString(item.create_date)}<time datetime={item.create_date}>
            {dateString(item.create_date)}
          </time>{/if}
      </div>
      {#if item.caption}<Description text={item.caption} />{/if}
      <div class="tags">
        {#each item.tags as tag, i (i)}
          <a
            href={'/search/' + encodeURIComponent(tag.name) + '?target=exact'}
            title={tag.translated_name || tag.name}
          >
            <Tag color="var(--muted)" bgColor="var(--soft)">#{tag.name}</Tag>
          </a>
        {/each}
      </div>
      <a
        class="source text"
        href={'https://www.pixiv.net/artworks/' + item.id}
        target="_blank"
        rel="noreferrer"
        referrerpolicy="no-referrer"
      >
        原作 #{item.id}<Link size={14} />
      </a>
    </div>
  </section>
  <aside>
    <a class="author" href={'/artist/' + item.user.id}>
      <Avatar user={item.user} size={54} eager />
      <div class="ellipsis">
        <strong class="ellipsis">{item.user.name}</strong><small class="muted">查看画师主页</small>
      </div>
      <Right size={18} />
    </a>
    {#if !mobileDownload || compact}{@render saveActions()}{/if}
    <div class="sub">
      <button class="text" aria-label="复制图片" onclick={copy} disabled={copying}>
        <Copy size={16} />{copying ? '复制中' : '复制图片'}
      </button>
      <button class="text" onclick={() => (modal = 'qr')}><Qr size={16} />扫码下载</button>
      <button class="text" onclick={() => (app.panel = 'downloads')}>
        下载管理{app.downloads.running ? '（' + app.downloads.running + '）' : ''}
      </button>
    </div>
    <Related id={item.id} artist={item.user.id} {compact} {canvasHeight} />
  </aside>
</article>
{#if menu}
  <div class="quick" style:left={menu.x + 'px'} style:top={menu.y + 'px'}>
    <button onclick={current} disabled={!image.original}><Download size={16} />下载原图</button>
    <button onclick={copy}><Copy size={16} />复制图片</button>
    <button
      onclick={() => {
        menu = undefined;
        modal = 'share';
      }}
    >
      <ShareIcon size={16} />分享作品
    </button>
  </div>
{/if}
{#if zoomed}
  <Viewer
    {frame}
    title={item.title}
    src={image}
    {ratio}
    {blurhash}
    {index}
    count={list.length}
    {close}
    {turn}
    save={current}
  />
{:else if modal === 'share' || modal === 'qr'}
  <Share {item} {index} mobile={modal === 'qr'} {close} />
{:else if modal === 'folders'}
  <Folders {item} {close} />
{/if}

<style>
  .detail {
    position: relative;
    width: min(calc(100% - 2 * var(--gutter)), 1680px);
    margin-inline: auto;
    display: grid;
    grid-template-columns: minmax(0, min(calc(90svh * var(--aspect)), 1152px)) clamp(337px, 28vw, 430px);
    grid-template-rows: auto 1fr;
    column-gap: clamp(28px, 3.4vw, 58px);
    justify-content: center;
    align-items: start;
    padding-bottom: 56px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-top: max(18px, env(safe-area-inset-top));
  }
  .toolbar .btn {
    margin-right: auto;
  }
  .toolbar .icon {
    color: var(--muted);
  }
  .canvas {
    grid-area: 1 / 1 / span 2;
  }
  .canvas,
  aside {
    min-width: 0;
  }
  .stage {
    width: 100%;
    position: relative;
    background: var(--soft);
    border-radius: 0 0 24px 24px;
    box-shadow: var(--cover-shadow);
    overflow: hidden;
  }
  .work {
    display: block;
    width: 100%;
    height: 100%;
    cursor: zoom-in;
    touch-action: pan-y pinch-zoom;
    outline-offset: -4px;
  }
  .work:active {
    transform: none;
  }
  .expand,
  .pager {
    color: white;
    position: absolute;
    border-radius: 24px;
    background: #1719248f;
    backdrop-filter: blur(16px);
    box-shadow: var(--overlay-shadow);
    display: flex;
    align-items: center;
    opacity: 0;
    transition:
      opacity 0.22s ease,
      color 0.16s,
      background-color 0.16s,
      box-shadow 0.16s,
      transform 0.16s;
  }
  .stage:hover :is(.expand, .pager),
  .pager:has(:focus-visible),
  .expand:focus-visible {
    opacity: 1;
  }
  @media (hover: none) {
    .expand,
    .pager {
      display: none;
    }
  }
  .expand,
  .pager .icon {
    border-radius: 50%;
    corner-shape: round;
  }
  .pager .icon:hover {
    background: #ffffff30;
    color: white;
  }
  .expand {
    right: 16px;
    bottom: 16px;
  }
  .expand:hover {
    color: white;
    background: #151623d6;
  }
  .pager {
    left: 50%;
    transform: translateX(-50%);
    bottom: 16px;
    gap: 3px;
    font: 550 14px/1 system-ui;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pager span {
    padding: 0 5px;
  }
  .retry {
    position: absolute;
    top: calc(50% + 24px);
    left: calc(50% - 45px);
  }
  nav {
    display: flex;
    width: 100%;
    gap: 10px;
    overflow-x: auto;
    padding: 16px 6px 8px;
    scrollbar-width: thin;
  }
  nav button {
    width: 54px;
    height: 54px;
    overflow: hidden;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    flex-shrink: 0;
    background: var(--soft);
    box-shadow: var(--control-shadow);
  }
  nav button[aria-current] {
    outline: 2px solid var(--rose);
    outline-offset: 2px;
  }
  .meta {
    padding: 21px 0 0;
  }
  .name,
  .tools,
  .author,
  .sub,
  .stats,
  .stats span,
  .quick button {
    display: flex;
    align-items: center;
  }
  .name {
    align-items: flex-start;
    justify-content: space-between;
    gap: 18px;
  }
  h1 {
    font-size: clamp(23px, 2vw, 31px);
    overflow-wrap: anywhere;
  }
  .tools {
    color: var(--muted);
    flex-shrink: 0;
    margin: -1px -8px 0 0;
  }
  .tools :global(svg),
  .sub :global(svg) {
    filter: drop-shadow(var(--icon-shadow));
  }
  .favorite,
  .favorite:hover {
    color: var(--rose);
  }
  .stats {
    flex-wrap: wrap;
    gap: 8px 16px;
    margin-top: 10px;
    font-size: 13px;
    color: var(--muted);
  }
  .stats span {
    gap: 5px;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin: 20px 0 13px;
  }
  .tags a {
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .tags a:hover {
    transform: translateY(-2px);
  }
  .tags :global(.a-tag) {
    max-width: 100%;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    box-shadow: var(--edge-shadow);
    white-space: normal;
    font-size: 13px;
  }
  .source {
    font-size: 13px;
  }
  aside {
    padding-top: 22px;
  }
  .author {
    gap: 13px;
    margin-bottom: 22px;
  }
  .author > div {
    flex: 1;
  }
  .author strong {
    text-shadow: var(--caption-shadow);
    font-size: 18px;
    margin-bottom: 2px;
  }
  .author:hover strong {
    color: var(--accent);
  }
  .save {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  .save .btn {
    flex: 1;
    white-space: nowrap;
  }
  .save > small {
    width: 100%;
  }
  .sub {
    justify-content: space-between;
    padding: 13px 2px 17px;
    border-bottom: 1px solid var(--line);
  }
  .sub .text {
    font-size: 13px;
  }
  .quick {
    display: grid;
    padding: 6px;
    background: var(--surface);
    position: fixed;
    box-shadow: var(--float-shadow);
    border-radius: var(--a-radius);
    z-index: 12;
    width: 154px;
  }
  .quick button {
    padding: 10px;
    gap: 10px;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    font-size: 14px;
  }
  .quick button:hover {
    background: var(--soft);
  }
  @media (min-width: 901px) {
    .detail {
      grid-template-columns: minmax(0, min(max(420px, 90svh * var(--aspect)), 1152px)) clamp(
          337px,
          28vw,
          430px
        );
    }
  }
  @media (max-width: 900px) {
    .detail {
      display: block;
      width: min(100%, 750px);
      padding-bottom: 20px;
    }
    .toolbar {
      padding: calc(8px + env(safe-area-inset-top)) max(var(--gutter), env(safe-area-inset-right)) 8px
        max(var(--gutter), env(safe-area-inset-left));
    }
    .toolbar .btn,
    .toolbar .icon {
      min-height: 44px;
    }
    .toolbar .icon {
      width: 44px;
    }
    .stage {
      max-width: max(60%, calc((100svh - 60px - env(safe-area-inset-top)) * var(--aspect)));
      margin: 0 auto;
      border-radius: 20px;
    }
    .meta,
    aside,
    nav {
      padding-inline: var(--gutter);
    }
    aside {
      padding-top: 17px;
    }
    .handoff {
      padding: 18px var(--gutter) 0;
    }
    .meta {
      padding-top: 17px;
    }
    .meta .tags {
      margin: 14px 0 6px;
    }
    .author {
      margin-bottom: 16px;
    }
    .name {
      gap: 10px;
    }
    .tools {
      margin-top: -5px;
    }
    .tools .icon {
      width: 36px;
    }
    .author strong {
      font-size: 16px;
    }
    .stats {
      font-size: 12px;
      gap: 5px 12px;
      margin-top: 7px;
    }
    .sub {
      padding-bottom: 12px;
    }
    .expand {
      bottom: 12px;
      right: 12px;
    }
    .pager {
      bottom: 12px;
    }
    .stage .icon {
      width: 36px;
      height: 36px;
    }
  }
</style>
