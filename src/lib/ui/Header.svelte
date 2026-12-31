<script lang="ts">
  import { page } from '$app/state';
  import { navigating } from '$app/state';
  import Compass from '@lucide/svelte/icons/compass';
  import Chart from '@lucide/svelte/icons/chart-no-axes-column';
  import Heart from '@lucide/svelte/icons/heart';
  import History from '@lucide/svelte/icons/history';
  import Settings from '@lucide/svelte/icons/settings-2';
  import Download from '@lucide/svelte/icons/arrow-down-to-line';
  import SearchIcon from '@lucide/svelte/icons/search';
  import Bell from '@lucide/svelte/icons/bell';
  import User from '@lucide/svelte/icons/user-round';
  import { context } from '#lib/client/site.svelte.ts';
  import NewYear from './NewYear.svelte';
  import Search from './Search.svelte';

  const app = context();
  const links = [
    { href: '/', name: '发现', icon: Compass },
    { href: '/rank', name: '排行榜', icon: Chart },
    { href: '/collection', name: '收藏夹', icon: Heart },
    { href: '/history', name: '历史', icon: History },
  ];
  const pendingTab = $derived.by(() => {
    const target = navigating.to?.url.pathname;
    return target && links.some((link) => link.href === target) ? target : null;
  });
  let input: HTMLDivElement;
  let bell = $state<HTMLButtonElement>();
  const inboxId = $props.id();
  function focus(event: KeyboardEvent) {
    if (
      event.key !== '/' ||
      event.metaKey ||
      event.ctrlKey ||
      document.querySelector('dialog[open]') ||
      (event.target as Element)?.closest?.('input,textarea,select,[contenteditable]')
    )
      return;
    event.preventDefault();
    if (!input.offsetWidth) app.panel = 'search';
    else input.querySelector<HTMLInputElement>('input:not([readonly])')?.focus();
  }
</script>

<svelte:window onkeydown={focus} />
<a class="skip" href="#content">跳到主要内容</a>
<header class="wrap">
  <div class="bar">
    <a href="/" aria-label="Pixiviz 首页" class="logo">
      <span><img class="fade" src="/icons/android-chrome-192x192.png" alt="" width="40" height="40" /></span>
      <span class="wordmark">Pixiviz</span>
      <NewYear />
    </a>
    <nav aria-label="主导航" data-sveltekit-preload-code="eager">
      {#each links as link (link.href)}
        <a
          href={link.href}
          class={{
            pending: pendingTab === link.href && page.url.pathname !== link.href,
            leaving: !!pendingTab && pendingTab !== link.href && page.url.pathname === link.href,
          }}
          aria-current={page.url.pathname === link.href ? 'page' : undefined}
        >
          <link.icon size={22} strokeWidth={1.9} />{link.name}
        </a>
      {/each}
    </nav>
    <div class="search" bind:this={input}><Search /></div>
    <div class="tools" data-panel-launchers>
      <button class="icon compact" aria-label="打开搜索" onclick={() => (app.panel = 'search')}>
        <SearchIcon size={21} />
      </button>
      {#if app.notices.length || app.panel === 'notices'}
        <button
          class="icon notice"
          bind:this={bell}
          aria-label={app.unread.length ? '未读公告' : '站点公告'}
          title={app.unread[0]?.title || '站点公告'}
          aria-haspopup="dialog"
          aria-expanded={app.panel === 'notices'}
          aria-controls={app.panel === 'notices' ? inboxId : undefined}
          onclick={() => (app.panel = app.panel === 'notices' ? null : 'notices')}
        >
          <Bell size={20} />{#if app.unread.length}<i></i>{/if}
        </button>
        {#if bell && app.panel === 'notices'}
          {#await import('./NoticeInbox.svelte') then inbox}
            <inbox.default anchor={bell} id={inboxId} />
          {/await}
        {/if}
      {/if}
      <button class="icon" aria-label="下载管理" title="下载管理" onclick={() => (app.panel = 'downloads')}>
        <Download size={21} />{#if app.downloads.running}<i></i>{/if}
      </button>
      <button class="icon" aria-label="设置" title="设置" onclick={() => (app.panel = 'settings')}>
        <Settings size={21} />
      </button>
      <button
        class={['profile', { signed: app.user.account }]}
        aria-label={app.user.account ? '我的账号' : '登录'}
        onclick={() => (app.panel = 'account')}
      >
        {#if app.user.account}
          {Array.from(app.user.account.email)[0].toUpperCase()}
          {#if app.user.issue}<i></i>{/if}
        {:else}
          <User class="user-icon" size={20} /><span>登录</span>
        {/if}
      </button>
    </div>
  </div>
  {#if navigating.to}<div class="loading"></div>{/if}
</header>

<style>
  .skip {
    position: fixed;
    inset: 8px auto auto 10px;
    background: var(--text);
    color: var(--bg);
    z-index: 100;
    padding: 12px 20px;
    border-radius: var(--a-radius);
    transform: translateY(-150%);
  }
  .skip:focus {
    transform: translateY(0);
  }
  header {
    --inset: clamp(16px, 1.65vw, 26px);
    position: sticky;
    top: var(--nav-inset);
    margin-top: var(--nav-inset);
    z-index: 30;
    border-radius: 23px;
    box-shadow: var(--nav-shadow);
  }
  /* Blur a surface behind the controls. Applying a filter to the sticky
     element itself would trap the fixed mobile tab bar and search popup. */
  header::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background: var(--surface);
    border: 1px solid color-mix(in oklab, var(--line) 82%, transparent);
    border-radius: inherit;
  }
  @supports (backdrop-filter: blur(1px)) {
    header::before {
      background: color-mix(in oklab, var(--surface) 94%, transparent);
      backdrop-filter: blur(22px) saturate(1.35);
    }
  }
  .bar {
    height: var(--nav-height);
    padding-inline: var(--inset);
    display: flex;
    align-items: center;
    gap: clamp(21px, 2.65vw, 48px);
  }
  .logo {
    position: relative;
    display: flex;
    align-items: center;
    gap: 9px;
    font:
      700 25px/1 'Avenir Next',
      system-ui,
      sans-serif;
    letter-spacing: -1.25px;
  }
  .logo span:first-child {
    display: grid;
    place-items: center;
    width: 35px;
    height: 35px;
    overflow: hidden;
    border-radius: 11px;
    box-shadow: var(--control-shadow);
  }
  .logo img {
    width: 100%;
    height: 100%;
    transform: scale(1.15);
  }
  nav {
    display: flex;
    gap: 4px;
    height: 40px;
  }
  nav a {
    position: relative;
    font-size: 14px;
    font-weight: 550;
    padding-inline: clamp(14px, 1.2vw, 22px);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    display: flex;
    align-items: center;
    color: var(--muted);
    white-space: nowrap;
  }
  nav a:active {
    transform: scale(0.96);
  }
  nav a:is([aria-current]:not(.leaving), .pending),
  nav a:hover {
    color: var(--accent);
  }
  nav a:is([aria-current]:not(.leaving), .pending) {
    background: var(--tint);
    box-shadow: var(--edge-shadow);
  }
  @media (hover: hover) {
    nav a:not([aria-current], .pending):hover {
      background: var(--soft);
    }
  }
  .search {
    flex: 1;
    max-width: 450px;
    min-width: 0;
    margin-left: auto;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .icon,
  .profile {
    position: relative;
  }
  .notice[aria-expanded='true'] {
    background: var(--tint);
    color: var(--accent);
  }
  .tools .icon :global(svg) {
    filter: drop-shadow(var(--icon-shadow));
  }
  i {
    position: absolute;
    display: block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--rose);
    border: 2px solid var(--surface);
    top: 5px;
    right: 5px;
  }
  .profile {
    margin-left: 9px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    padding: 0 21px;
    background: var(--text);
    color: var(--bg);
    font-weight: 600;
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    box-shadow: var(--action-shadow);
    height: 38px;
  }
  .profile:hover {
    opacity: 0.83;
  }
  .profile.signed {
    border-radius: 50%;
    corner-shape: round;
    box-shadow: var(--control-shadow);
    width: 38px;
    padding: 0;
    font-size: 17px;
    background: var(--tint);
    color: var(--accent);
  }
  .compact,
  nav :global(svg),
  .profile :global(svg) {
    display: none;
  }
  .loading {
    position: absolute;
    inset: auto 23px 0;
    pointer-events: none;
    border-radius: 2px;
    background: var(--rose);
    height: 2px;
    transform-origin: left;
    animation: progress 2s ease-out both;
  }
  @keyframes progress {
    from {
      transform: scaleX(0);
    }
    to {
      transform: scaleX(0.94);
    }
  }
  @media (max-width: 1120px) {
    .bar {
      gap: 20px;
    }
    nav {
      gap: 1px;
    }
    nav a {
      font-size: 14px;
      padding-inline: 11px;
    }
    .tools {
      gap: 0;
    }
    .profile {
      padding: 0 14px;
    }
  }
  @media (max-width: 940px) {
    .search {
      display: none;
    }
    .tools {
      margin-left: auto;
    }
    .compact {
      display: flex;
    }
  }
  @media (680px < width <= 720px) {
    .bar:has(.notice) nav a {
      padding-inline: 8px;
    }
  }
  @media (max-width: 680px) {
    header {
      --inset: 11px;
      border-radius: 19px;
    }
    .bar {
      gap: 6px;
    }
    .logo {
      margin-left: 2px;
      font-size: 21px;
      gap: 7px;
    }
    .logo span:first-child {
      width: 31px;
      height: 31px;
      border-radius: 10px;
    }
    nav {
      position: fixed;
      inset: auto 0 calc(14px + var(--safe));
      width: min(calc(100% - 40px), 420px);
      margin: auto;
      padding: 6px;
      background: color-mix(in oklab, var(--surface) 92%, transparent);
      border: 1px solid color-mix(in oklab, var(--surface) 82%, var(--line));
      backdrop-filter: blur(22px) saturate(1.4);
      border-radius: 32px;
      box-shadow: var(--float-shadow);
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 2px;
      height: 66px;
    }
    nav a {
      padding-inline: 4px;
      border-radius: 26px;
      corner-shape: round;
      flex-direction: column;
      gap: 3px;
      font-size: 11px;
      justify-content: center;
    }
    nav :global(svg),
    .profile :global(svg) {
      display: block;
    }
    nav a[aria-current]::after,
    .profile span {
      display: none;
    }
    .profile,
    .profile.signed {
      padding: 0;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      corner-shape: round;
      box-shadow: var(--control-shadow);
      background: var(--tint);
      color: var(--accent);
      margin-left: 4px;
    }
  }
  @media (max-width: 389px) {
    .tools .icon {
      width: 36px;
    }
    .logo {
      font-size: 19px;
    }
  }
  @media (max-width: 351px) {
    .bar:has(.notice) .wordmark {
      display: none;
    }
  }
  @media (max-width: 319px) {
    .wordmark {
      display: none;
    }
  }
</style>
