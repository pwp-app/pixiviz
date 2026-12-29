<script lang="ts">
  import type { Tile } from '#lib/library.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { explain } from '#lib/client/errors.ts';
  import { snapshot, folderName } from '#lib/library.ts';
  import Check from '@lucide/svelte/icons/check';
  import Folder from '@lucide/svelte/icons/folder';
  import Modal from './Modal.svelte';
  let { item, close }: { item: Tile; close: () => void } = $props();
  const app = context();
  let name = $state('');
  let error = $state('');
  async function create() {
    try {
      const folder = folderName(name);
      if (app.user.library.folders[folder]) {
        error = '这个收藏夹已存在。';
        return;
      }
      await app.user.edit({ kind: 'save', item: snapshot(item), folder });
      close();
      app.notify('已加入收藏夹');
    } catch (cause) {
      error = explain(cause);
    }
  }
</script>

<Modal title="选择收藏夹" {close}>
  <div class="stack">
    <div class="folders">
      {#each Object.entries(app.user.library.folders) as [folder, list] (folder)}
        {const saved = $derived(list.some((entry) => entry.id === item.id))}
        <button aria-pressed={saved} onclick={() => app.user.toggle(item, folder)}>
          <Folder size={18} /><span class="ellipsis">{folder === 'default' ? '默认收藏夹' : folder}</span>
          <small class="muted">{list.length}</small>
          {#if saved}<Check size={17} />{/if}
        </button>
      {/each}
    </div>
    <form
      class="actions"
      onsubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <input
        class="input"
        aria-label="新收藏夹名称"
        placeholder="新收藏夹名称"
        bind:value={name}
        maxlength="50"
        required
      />
      <button class="btn" disabled={!name.trim()}>新建并收藏</button>
    </form>
    {#if error}<small class="danger" role="alert">{error}</small>{/if}
    <button class="btn primary" onclick={close}>完成</button>
  </div>
</Modal>

<style>
  .folders {
    display: grid;
    gap: 5px;
  }
  .folders button {
    display: flex;
    align-items: center;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    min-height: 48px;
    gap: 10px;
    padding: 6px 12px;
  }
  .folders span {
    text-align: left;
    flex: 1;
  }
  .folders button:hover {
    background: var(--soft);
  }
  .folders button[aria-pressed='true'] {
    background: var(--tint);
    box-shadow: var(--edge-shadow);
    color: var(--accent);
  }
  input {
    flex: 1;
  }
</style>
