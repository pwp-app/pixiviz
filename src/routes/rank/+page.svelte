<script lang="ts">
  import { goto, snapshot } from '$app/navigation';
  import { navigating } from '$app/state';
  import Left from '@lucide/svelte/icons/chevron-left';
  import Right from '@lucide/svelte/icons/chevron-right';
  import RankDate from '#lib/ui/RankDate.svelte';
  import { modes } from '#core/contracts.ts';
  import { rankingDate, rankingPath, rankingTitle } from '#lib/seo.ts';
  import Seo from '#lib/ui/Seo.svelte';
  import Feed from '#lib/ui/Feed.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let feed = $state<Feed>();
  let streamedFirst = $state.raw<NonNullable<PageProps['data']['first']> | null>(null);
  $effect(() => {
    streamedFirst = null;
    const pending = data.pendingFirst;
    if (!pending) return;
    let cancelled = false;
    void pending.then((result) => {
      if (!cancelled) streamedFirst = result;
    });
    return () => {
      cancelled = true;
    };
  });
  const first = $derived(data.first ?? streamedFirst);
  snapshot({
    id: 'rank-feed',
    capture: () => feed?.capture(),
    restore: (value) => feed?.restore(value),
  });
  const earliest = '2007-09-10';
  const requested = $derived(data.date <= data.latest ? rankingDate(data.date) : '');
  const day = $derived(rankingDate(first?.value?.date) || requested);
  const selected = $derived(day && day <= data.latest ? day : data.latest);
  const name = $derived(rankingTitle(data.mode));
  const cover = $derived(first?.value?.illusts[0]);
  let unit = $derived(data.mode.startsWith('week') ? '周' : data.mode === 'month' ? '月' : '天');
  function step(direction: number) {
    const date = new Date(selected);
    if (unit === '月') {
      const day = date.getUTCDate();
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + direction);
      const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      date.setUTCDate(Math.min(day, end));
    } else date.setUTCDate(date.getUTCDate() + direction * (unit === '周' ? 7 : 1));
    return date.toISOString().slice(0, 10);
  }
  const link = (mode: string, date: string) =>
    '/rank?mode=' + mode + (date ? '&date=' + encodeURIComponent(date) : '');
  const pendingMode = $derived.by(() => {
    const to = navigating.to?.url;
    if (to?.pathname !== '/rank') return null;
    const raw = to.searchParams.get('mode') || 'day';
    return Object.hasOwn(modes, raw) ? raw : 'day';
  });
</script>

<Seo
  card={'rank/' + data.mode + (day ? '/' + day : '')}
  imageAlt={cover && name + ' · ' + cover.user.name + '《' + cover.title + '》'}
  title={name + (day ? ' · ' + day : '')}
  ranking={first?.value}
  description={'查看' +
    (day ? ' ' + day + ' ' : '最新') +
    name +
    '的入榜作品、画师和名次，也可按日期回看往期榜单。'}
  path={rankingPath(data.mode, requested)}
/>
<div class="wrap">
  <div class="heading">
    <h1>排行榜</h1>
    {#if first?.value?.local_only}<small>本地备选</small>{/if}
    <div class="dates">
      {#if step(-1) >= earliest}
        <a class="icon" aria-label={'上一' + unit} href={link(data.mode, step(-1))}><Left size={19} /></a>
      {:else}<button class="icon" aria-label={'上一' + unit} disabled><Left size={19} /></button>{/if}
      <RankDate
        value={selected}
        min={earliest}
        max={data.latest}
        onchange={(date) => void goto(link(data.mode, date))}
      />
      {#if step(1) <= data.latest}<a class="icon" aria-label={'下一' + unit} href={link(data.mode, step(1))}>
          <Right size={19} />
        </a>
      {:else}<button class="icon" aria-label={'下一' + unit} disabled><Right size={19} /></button>{/if}
    </div>
  </div>
  <nav aria-label="榜单类型" data-sveltekit-preload-code="viewport">
    {#each Object.entries(modes) as [mode, name] (mode)}
      <a
        href={link(mode, data.date)}
        class={{
          pending: pendingMode === mode && mode !== data.mode,
          leaving: !!pendingMode && pendingMode !== mode && mode === data.mode,
        }}
        aria-current={mode === data.mode ? 'page' : undefined}
      >
        {name}
      </a>
    {/each}
  </nav>
  {#if !first}
    <div class="feed-skeleton" role="status" aria-busy="true" aria-label="正在加载榜单">
      {#each Array(8) as _, i (i)}
        <div class="card-skeleton"></div>
      {/each}
    </div>
  {:else}
    {#key first}
      <Feed
        bind:this={feed}
        initial={first}
        ranked
        priority
        route="illust/rank"
        params={{ mode: data.mode, date: data.date }}
        empty="这天暂无榜单"
      />
    {/key}
  {/if}
</div>

<style>
  nav {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 -7px 16px;
    overflow-x: auto;
    padding: 6px 7px 10px;
    scrollbar-width: none;
  }
  nav a {
    white-space: nowrap;
    flex-shrink: 0;
    font-weight: 550;
    font-size: 14px;
    padding: 9px 17px;
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    color: var(--muted);
  }
  nav a:active {
    transform: scale(0.97);
  }
  @media (hover: hover) {
    nav a:not([aria-current], .pending):hover {
      background: var(--soft);
    }
  }
  nav a:is([aria-current]:not(.leaving), .pending) {
    background: var(--text);
    box-shadow: var(--action-shadow);
    color: var(--bg);
  }
  .dates {
    display: flex;
    align-items: center;
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    gap: 0;
    box-shadow: var(--control-shadow);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  @media (max-width: 680px) {
    .heading {
      gap: 5px;
      margin-bottom: 14px;
    }
    .dates .icon {
      width: 32px;
      height: 36px;
    }
    nav {
      gap: 3px;
      margin: 0 calc(-1 * var(--gutter)) 15px;
      padding-inline: var(--gutter);
    }
    nav a {
      padding: 8px 14px;
    }
  }
</style>
