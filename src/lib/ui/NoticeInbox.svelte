<script lang="ts">
  import { onMount } from 'svelte';
  import X from '@lucide/svelte/icons/x';
  import Refresh from '@lucide/svelte/icons/refresh-cw';
  import Down from '@lucide/svelte/icons/chevron-down';
  import Bell from '@lucide/svelte/icons/bell';
  import Check from '@lucide/svelte/icons/check-check';
  import { context } from '#lib/client/site.svelte.ts';
  import Flyout from './Flyout.svelte';

  let { anchor, id }: { anchor: HTMLButtonElement; id: string } = $props();
  const app = context();
  let reading = $state('');
  function close() {
    if (app.panel === 'notices') app.panel = null;
  }
  onMount(() => {
    void app.checkNotices();
  });
</script>

<Flyout {anchor} {id} {close} label="站点公告" width={372}>
  <div class="top">
    <h2>站点公告</h2>
    <button
      class="icon"
      aria-label="刷新公告"
      disabled={app.loadingNotices || !app.online}
      onclick={() => app.checkNotices(true)}
    >
      <Refresh size={16} class={app.loadingNotices ? 'spin' : ''} />
    </button>
    <button
      class="icon"
      aria-label="关闭公告"
      onclick={() => {
        close();
        anchor.focus({ preventScroll: true });
      }}
    >
      <X size={18} />
    </button>
  </div>
  {#if !app.online || app.noticeIssue}
    <p class="help" role="status">
      {!app.online ? '已离线，联网后更新公告。' : '暂时无法更新公告，请稍后重试。'}
    </p>
  {/if}
  <div class="list">
    {#each app.notices as notice, i (notice.id)}
      <section>
        <h3>
          <button
            class="summary"
            aria-expanded={reading === notice.id}
            aria-controls={id + '-post-' + i}
            onclick={() => {
              reading = reading === notice.id ? '' : notice.id;
              if (reading) app.seen(notice.id);
            }}
          >
            {#if !app.read.includes(notice.id)}<span class="new"><span class="sr-only">未读</span></span>{/if}
            <span>{notice.title}</span>
            <Down size={16} />
          </button>
        </h3>
        <div id={id + '-post-' + i} hidden={reading !== notice.id} class="body">
          <p>{notice.content}</p>
          {#if notice.footer}<small class="muted">{notice.footer}</small>{/if}
        </div>
      </section>
    {:else}
      <div class="blank muted">
        <Bell size={26} strokeWidth={1.6} />{app.loadingNotices
          ? '正在检查公告…'
          : app.noticeIssue || !app.online
            ? '暂时没有可显示的公告'
            : '目前没有新公告'}
      </div>
    {/each}
  </div>
  {#if app.unread.length || app.user.admin}
    <div class="actions">
      {#if app.unread.length}
        <button class="link" onclick={() => app.seen()}><Check size={16} />全部标为已读</button>
      {/if}
      {#if app.user.admin}<a href="/admin" class="text">管理公告</a>{/if}
    </div>
  {/if}
</Flyout>

<style>
  .top {
    display: flex;
    align-items: center;
    padding: 9px 9px 6px 19px;
    background: var(--surface);
    position: sticky;
    top: 0;
    z-index: 1;
  }
  h2 {
    flex: 1;
    font-size: 17px;
  }
  .help {
    padding: 2px 20px 6px;
  }
  .list {
    padding: 0 10px 10px;
  }
  section + section {
    border-top: 1px solid var(--line);
  }
  .summary {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 48px;
    padding: 10px;
    text-align: left;
    border-radius: var(--button-radius-sm);
    font-weight: 550;
    font-size: 15px;
    line-height: 1.5;
  }
  .summary:hover {
    background: var(--soft);
  }
  .summary > span:last-of-type {
    flex: 1;
    overflow-wrap: anywhere;
  }
  .summary :global(svg) {
    color: var(--muted);
    transition: transform 0.15s;
  }
  .summary[aria-expanded='true'] :global(svg) {
    transform: rotate(180deg);
  }
  .new {
    width: 7px;
    height: 7px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--rose);
  }
  .body {
    padding: 1px 10px 14px;
    overflow-wrap: anywhere;
    line-height: 1.75;
  }
  .body p {
    white-space: pre-wrap;
  }
  small {
    display: block;
    margin-top: 10px;
  }
  .actions {
    border-top: 1px solid var(--line);
    padding: 7px 20px;
    display: flex;
    justify-content: space-between;
  }
  .blank {
    display: grid;
    justify-items: center;
    gap: 13px;
    padding: 30px 0 38px;
  }
</style>
