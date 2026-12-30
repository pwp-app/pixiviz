<script lang="ts">
  import { Skeleton } from '@any-design/anyui/svelte';
  import { context } from '#lib/client/site.svelte.ts';
  import { explain } from '#lib/client/errors.ts';
  import Heart from '@lucide/svelte/icons/heart';
  import History from '@lucide/svelte/icons/history';
  import NoResults from '@lucide/svelte/icons/search-x';
  import Trash from '@lucide/svelte/icons/trash-2';
  import Cloud from '@lucide/svelte/icons/cloud';
  import Search from '@lucide/svelte/icons/search';
  import Picker from './Picker.svelte';
  import X from '@lucide/svelte/icons/x';
  import Gallery from './Gallery.svelte';
  import Empty from './Empty.svelte';
  import Modal from './Modal.svelte';
  import Seo from './Seo.svelte';

  let { history = false }: { history?: boolean } = $props();
  const app = context();
  const user = app.user;
  let clear = $state(false);
  let query = $state('');
  let searchField = $state<HTMLInputElement>();
  let folder = $state('');
  let groups = $derived(Object.keys(user.library.folders));
  let selected = $derived(folder && groups.includes(folder) ? folder : '');
  let source = $derived(
    history ? user.library.history : selected ? user.library.folders[selected] : user.favorites,
  );
  let list = $derived(
    source.filter((item) =>
      [item.title, item.user.name, String(item.id)].some((value) =>
        value.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    ),
  );
  async function clearHistory() {
    try {
      await user.edit({ kind: 'clear', before: Date.now() });
      query = '';
      app.notify('已清空浏览历史');
    } catch (error) {
      app.notify(explain(error));
    }
    clear = false;
  }
</script>

<Seo
  card={history ? 'history' : 'collection'}
  path={history ? '/history' : '/collection'}
  description={history
    ? '回看最近浏览的作品，按标题、画师或作品 ID 查找浏览记录。'
    : '在 Pixiviz 管理收藏夹，整理喜欢的插画，登录后在不同设备间同步收藏。'}
/>
<div class="wrap">
  <div class="heading">
    <div class="headline">
      <h1>{history ? '浏览历史' : '收藏夹'}</h1>
      {#if user.ready}<small>{source.length} 件作品</small>{/if}
    </div>
    <div class="actions">
      {#if history && source.length}<button class="btn" onclick={() => (clear = true)}>
          <Trash size={16} />清空历史
        </button>{/if}
      <button class="text" onclick={() => (app.panel = 'account')}>
        <Cloud size={18} />
        {user.account
          ? user.issue
            ? '同步异常'
            : !app.online
              ? '离线'
              : user.syncing
                ? '同步中'
                : user.pending
                  ? '待同步'
                  : '已同步'
          : '仅本机'}
      </button>
    </div>
  </div>
  {#if !user.ready}
    <div class="skeleton">
      {#each Array(5) as _, i (i)}
        <Skeleton shape="block" style="width:100%; height:220px;" />
      {/each}
    </div>
  {:else if !source.length && (!selected || history)}
    <Empty
      title={history ? '还没有浏览记录' : '还没有收藏作品'}
      message={history
        ? '打开作品后，最近浏览的 200 件作品会出现在这里。'
        : '点一下作品旁的爱心，就可以在这里找到它。'}
      home
      icon={history ? History : Heart}
    >
      <button class="link" onclick={() => (app.panel = 'import')}>迁移记录或导入备份</button>
    </Empty>
  {:else}
    <search>
      {#if !history && groups.length > 1}
        <Picker
          label="选择收藏夹"
          value={selected}
          width="min(184px,100%)"
          items={[
            { value: '', text: '全部收藏' },
            ...groups.map((name) => ({ value: name, text: name === 'default' ? '默认收藏夹' : name })),
          ]}
          onchange={(choice) => (folder = choice)}
        />
      {/if}
      <div class="filter">
        <Search size={18} /><input
          bind:this={searchField}
          class="input"
          type="search"
          bind:value={query}
          placeholder="筛选作品、画师或 ID"
          aria-label="筛选作品"
        />
        {#if query}
          <button
            type="button"
            aria-label="清除筛选"
            onclick={() => {
              query = '';
              searchField?.focus();
            }}
          >
            <X size={16} />
          </button>
        {/if}
      </div>
    </search>
    {#if list.length}<Gallery items={list} {history} personal folder={selected || undefined} priority />
    {:else if query}<Empty icon={NoResults} title="没有匹配的作品" message="尝试更短的关键词。">
        <button
          class="btn"
          onclick={() => {
            query = '';
            searchField?.focus();
          }}
        >
          清空关键词
        </button>
      </Empty>
    {:else}<Empty icon={Heart} title="这个收藏夹还没有作品">
        <button class="btn" onclick={() => (folder = '')}>查看全部收藏</button>
      </Empty>{/if}
  {/if}
</div>
{#if clear}
  <Modal title="清空浏览历史？" close={() => (clear = false)}>
    <div class="stack">
      <p>
        将删除 {source.length} 条浏览记录。{user.account
          ? '同步后，其他设备上的历史也会被清除。'
          : ''}收藏夹不受影响。
      </p>
      <div class="actions">
        <button class="btn" onclick={() => (clear = false)}>取消</button>
        <button class="btn primary" onclick={clearHistory}>确认清空</button>
      </div>
    </div>
  </Modal>
{/if}

<style>
  search {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 24px;
  }
  .filter {
    position: relative;
    width: min(100%, 360px);
  }
  .filter > :global(svg) {
    position: absolute;
    left: 15px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--muted);
  }
  input {
    appearance: none;
    padding-inline: 44px;
  }
  input::-webkit-search-cancel-button {
    appearance: none;
  }
  .filter button {
    display: grid;
    place-items: center;
    position: absolute;
    right: 0;
    inset-block: 0;
    width: 44px;
    color: var(--muted);
  }
  .filter button:hover {
    color: var(--accent);
  }
  .skeleton {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: var(--gap);
  }
  @media (max-width: 680px) {
    .actions .btn {
      font-size: 13px;
      padding-inline: 11px;
      min-height: 36px;
    }
  }
</style>
