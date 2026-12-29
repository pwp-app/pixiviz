<script lang="ts">
  import Chevron from '@lucide/svelte/icons/chevron-down';
  import { encryptedLength, MAX_LIBRARY_LENGTH } from '#lib/client/crypto.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { collected, HISTORY_LIMIT, FOLDER_LIMIT, type Library } from '#lib/library.ts';
  import { planImport } from '#lib/library-import.ts';
  import { untrack } from 'svelte';

  let {
    data,
    saving,
    commit,
  }: {
    data: Library;
    saving: boolean;
    commit: (changes: Library) => void;
  } = $props();
  const user = context().user;
  const id = $props.id();
  const folders = $derived(Object.keys(data.folders).filter((name) => data.folders[name].length));
  let chosen = $state<string[]>(untrack(() => [...folders]));
  let expanded = $state(false);
  let includeHistory = $state(false);
  const includeFavorites = $derived(chosen.length > 0);
  const partial = $derived(includeFavorites && chosen.length < folders.length);
  const selected = $derived({
    ...data,
    folders: Object.fromEntries(chosen.map((name) => [name, data.folders[name]])),
  });
  const favorites = $derived(collected(data).length);
  const plan = $derived(planImport(user.library, selected, includeFavorites, includeHistory));
  const tooLarge = $derived(
    user.account && plan.changed && encryptedLength(plan.result) > MAX_LIBRARY_LENGTH,
  );
</script>

{#if favorites || data.history.length}
  <div class="options">
    <div class="collection">
      <label>
        <input
          type="checkbox"
          aria-label="收藏和收藏夹"
          aria-describedby={id + '-favorites'}
          checked={includeFavorites && !partial}
          indeterminate={partial}
          onchange={(event) => (chosen = event.currentTarget.checked ? [...folders] : [])}
          disabled={saving || !favorites}
        />
        <span>
          <strong>收藏和收藏夹</strong>
          <small id={id + '-favorites'}>
            {partial
              ? '已选择 ' + chosen.length + ' 个收藏夹，共 ' + collected(selected).length + ' 件'
              : favorites
                ? favorites + ' 件作品，' + folders.length + ' 个收藏夹'
                : '没有可导入的收藏'}
          </small>
        </span>
      </label>
      {#if folders.length > 1}
        <button
          class="link"
          aria-expanded={expanded}
          aria-controls={id + '-folders'}
          disabled={saving}
          onclick={() => (expanded = !expanded)}
        >
          {expanded ? '收起' : '选择'}<Chevron size={15} />
        </button>
      {/if}
    </div>
    {#if folders.length > 1}
      <div id={id + '-folders'} class="folders" hidden={!expanded}>
        {#if expanded}
          {#each folders as name (name)}
            <label>
              <input type="checkbox" bind:group={chosen} value={name} disabled={saving} />
              <span>{name === 'default' ? '默认收藏夹' : name}</span>
              <small>{data.folders[name].length} 件</small>
            </label>
          {/each}
        {/if}
      </div>
    {/if}
    <label class="history">
      <input
        type="checkbox"
        aria-label="浏览历史"
        aria-describedby={id + '-history'}
        bind:checked={includeHistory}
        disabled={saving || !data.history.length}
      />
      <span>
        <strong>浏览历史</strong>
        <small id={id + '-history'}>
          {data.history.length
            ? data.history.length + ' 条记录，合并后保留最近 ' + HISTORY_LIMIT + ' 条'
            : '没有可导入的历史'}
        </small>
      </span>
    </label>
  </div>

  <div class="summary" aria-live="polite" aria-atomic="true">
    {#if tooLarge}
      <p class="danger">合并后会超过账号同步容量。请减少所选内容，或退出账号后导入到本机。</p>
    {:else if !includeFavorites && !includeHistory}
      <p>请选择要迁移的内容。</p>
    {:else if !plan.changed}
      <p>所选内容没有新记录可合并。</p>
    {:else}
      {#if includeFavorites}
        <p>
          新增 {plan.newFavorites} 件收藏{plan.copies > plan.newFavorites
            ? '，另有 ' + (plan.copies - plan.newFavorites) + ' 项收藏会加入其他收藏夹'
            : ''}。
        </p>
        {#if plan.continuations}
          <p>收藏夹每个最多 {FOLDER_LIMIT} 件，超出的作品将分到 {plan.continuations} 个新收藏夹。</p>
        {/if}
      {/if}
      {#if includeHistory}
        <p>新增 {plan.newHistory} 条历史{plan.updated ? '，更新 ' + plan.updated + ' 条浏览时间' : ''}。</p>
        {#if plan.replaced}
          <p class="danger">当前最早的 {plan.replaced} 条记录会超出保留范围。</p>
        {/if}
      {/if}
    {/if}
    {#if plan.beforeClear}
      <p>会跳过上次清空前的 {plan.beforeClear} 条历史。</p>
    {/if}
  </div>
  <p class="help">受限作品和重复记录会自动跳过。迁移后，原始数据仍会保留。</p>
  <button
    class="btn primary big"
    disabled={saving || tooLarge || !plan.changed || !user.persistent}
    onclick={() => commit(plan.additions)}
  >
    {saving ? '正在合并…' : '确认合并'}
  </button>
{:else}
  <p>未找到可以迁移的收藏或历史。已自动跳过受限或无效的作品。</p>
{/if}

<style>
  .options {
    border: 1px solid var(--line);
    border-radius: var(--a-radius);
    box-shadow: var(--edge-shadow);
  }
  label {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 14px 16px;
    cursor: pointer;
  }
  label:has(input:disabled) {
    cursor: default;
  }
  .collection {
    display: flex;
    align-items: center;
  }
  .collection label {
    flex: 1;
    padding-right: 6px;
  }
  .collection button {
    min-height: 44px;
    padding: 0 12px 0 5px;
    gap: 3px;
  }
  .collection button[aria-expanded='true'] :global(svg) {
    transform: rotate(180deg);
  }
  .folders {
    max-height: 180px;
    overflow-y: auto;
    margin: 0 8px 9px;
    background: var(--soft);
    border-radius: var(--a-radius-sm);
  }
  .folders label {
    min-height: 44px;
    padding: 8px 12px;
    gap: 10px;
  }
  .folders span {
    overflow-wrap: anywhere;
    font-size: 14px;
  }
  .folders small {
    margin-left: auto;
    white-space: nowrap;
  }
  .history {
    border-top: 1px solid var(--line);
  }
  span {
    display: grid;
    gap: 3px;
  }
  small {
    color: var(--muted);
  }
  @media (max-height: 685px) {
    label {
      padding-block: 10px;
    }
  }
  .summary {
    font-size: 14px;
  }
</style>
