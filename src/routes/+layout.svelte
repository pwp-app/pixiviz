<script lang="ts">
  import '@any-design/anyui/styles/index.css';
  import '../app.css';
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { afterNavigate, onNavigate } from '$app/navigation';
  import BackToTop from '#lib/ui/BackToTop.svelte';
  import { startPageTransition } from '#lib/client/transitions.ts';
  import { publicPath, robotsDirective } from '#lib/links.ts';
  import { alternateSite } from '#jindan';
  import { init } from '#lib/client/site.svelte.ts';
  import Header from '#lib/ui/Header.svelte';
  import Seo from '#lib/ui/Seo.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();
  const app = init(untrack(() => data.boot));
  const robots = $derived(robotsDirective(page.route.id));
  let focused = $derived(page.url.pathname.startsWith('/pic/'));
  let alternate = $derived.by(() => {
    const current = new URL(page.url.href);
    current.pathname = publicPath(
      current.pathname === '/offline' ? current.searchParams.get('from') : current.pathname,
    );
    return alternateSite(app.config, current);
  });
  let dismissed = $state(false);
  let preconnectImages = $derived(
    (app.config.services.images || []).find(
      (origin) => origin.startsWith('https://') && origin !== page.url.origin,
    ),
  );
  let preconnectApi = $derived(
    (app.config.services.api || []).find(
      (origin) => origin.startsWith('https://') && origin !== page.url.origin && origin !== preconnectImages,
    ),
  );
  onNavigate((navigation) => startPageTransition(navigation, !!app.settings.maintenance));
  afterNavigate((nav) => {
    if (nav.shallow) return;
    app.panel = null;
    // history.length also counts forward entries and pages visited before opening the site.
    if (nav.from) {
      const delta = nav.type === 'popstate' ? nav.delta : 1;
      app.historyDepth = Math.max(0, app.historyDepth + delta);
    }
  });
  onMount(() => {
    const cleanup = app.mount();
    queueMicrotask(() => document.dispatchEvent(new Event('pixiviz:mounted')));
    return cleanup;
  });
</script>

<svelte:head>
  {#if robots}<meta name="robots" content={robots} />{/if}
  {#if preconnectImages}
    <link rel="preconnect" href={preconnectImages} crossorigin="anonymous" />
  {/if}
  {#if preconnectApi}
    <link rel="preconnect" href={preconnectApi} crossorigin="anonymous" />
  {/if}
</svelte:head>
{#if !focused || app.settings.maintenance}<Header />{/if}
{#if app.update || !app.online || (alternate && !dismissed)}
  <aside class="banner" aria-label="站点状态">
    {#if alternate && !dismissed}
      <span>站点已迁移。换域名前请同步或导出本机记录。</span>
      <button class="link" onclick={() => (app.panel = 'import')}>备份</button>
      <a class="link" href={alternate} rel="noreferrer">访问 {new URL(alternate).hostname}</a>
      <button class="text" onclick={() => (dismissed = true)}>稍后</button>
    {:else if !app.online}当前离线，已保存的收藏和历史仍可查看。
    {:else if app.update}
      新版本已就绪。<button class="link" disabled={!!app.downloads.running} onclick={() => app.activate()}>
        刷新更新
      </button>
    {/if}
  </aside>
{/if}
<main id="content" tabindex="-1">
  {#if app.settings.maintenance && !['/history', '/collection', '/offline', '/admin', '/about', '/privacy', '/tos'].includes(page.url.pathname)}
    <Seo card="maintenance" description="Pixiviz 正在维护，部分功能暂时不可用，请稍后再试。" />
    <h1 class="sr-only">站点维护中</h1>
    <Empty title="站点维护中" message={app.settings.maintenance} />
  {:else}
    {@render children()}
  {/if}
</main>
{#if !focused}
  <footer class="wrap actions">
    <a href="/about">关于 Pixiviz</a>
    {#if app.settings.guide}<a href={app.settings.guide} target="_blank" rel="noreferrer">使用指南</a>{/if}
    {#if app.settings.sponsor}<a href="/sponsor">发电名录</a>{/if}
    <a href="/privacy">隐私说明</a>
    <a href="/tos">服务条款</a>
    <button onclick={() => (app.panel = 'install')}>安装应用</button>
  </footer>
{/if}
<BackToTop hasTabBar={!focused} />
<div class="feedback" role="status" aria-live="polite">
  {#if app.toast}<div class="toast">{app.toast}</div>{/if}
</div>
{#if app.panel && app.panel !== 'notices'}
  {#await import('#lib/ui/Panels.svelte')}
    <div class="feedback" role="status"><div class="toast waiting">正在打开…</div></div>
  {:then panels}
    <panels.default />
  {:catch}
    <div class="feedback" role="alert">
      <button class="toast dismiss" onclick={() => (app.panel = null)}>面板加载失败，请稍后重试。关闭</button>
    </div>
  {/await}
{/if}

<style>
  main {
    min-height: calc(100svh - var(--header) - 130px);
    display: flow-root;
  }
  main:focus {
    outline: none;
  }
  footer {
    border-top: 1px solid var(--line);
    padding-block: 22px 32px;
    padding-right: max(0px, 84px - var(--gutter));
    gap: 4px 22px;
    color: var(--muted);
    margin-top: 38px;
    font-size: 13px;
  }
  footer :is(a, button) {
    display: inline-flex;
    align-items: center;
    min-height: 32px;
  }
  footer a:hover,
  footer button:hover {
    color: var(--accent);
  }
  .banner {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: center;
    padding: 8px 15px;
    gap: 0 12px;
    font-size: 14px;
    background: var(--tint);
    box-shadow: var(--edge-shadow);
  }
  .feedback {
    position: fixed;
    display: grid;
    place-items: center;
    bottom: calc(44px + var(--safe));
    inset-inline: 0;
    z-index: 50;
    pointer-events: none;
  }
  .toast.waiting {
    animation-delay: 200ms;
    animation-fill-mode: backwards;
  }
  .dismiss {
    pointer-events: auto;
  }
  .toast {
    max-width: 86vw;
    padding: 12px 20px;
    background: var(--text);
    color: var(--bg);
    border-radius: var(--a-radius);
    animation: appear 0.2s ease-out;
    box-shadow: var(--float-shadow);
    font-size: 14px;
  }
  @media (max-width: 680px) {
    main {
      min-height: max(10rem, calc(100svh - var(--header) - 244px - var(--safe)));
    }
    .feedback {
      bottom: calc(94px + var(--safe));
    }
    footer {
      font-size: 12px;
      margin-top: 20px;
      padding-block: 20px;
    }
  }
</style>
