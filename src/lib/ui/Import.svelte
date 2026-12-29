<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import Cloud from '@lucide/svelte/icons/cloud-download';
  import Folder from '@lucide/svelte/icons/folder-input';
  import Device from '@lucide/svelte/icons/hard-drive';
  import Restore from '@lucide/svelte/icons/archive-restore';
  import Download from '@lucide/svelte/icons/arrow-down-to-line';
  import Check from '@lucide/svelte/icons/circle-check';
  import { context } from '#lib/client/site.svelte.ts';
  import { exportBackup } from '#lib/client/media.ts';
  import { readLocalLegacy, importPixland, importSavedPixland, hasPixlandLogin } from '#lib/client/legacy.ts';
  import { collected, type Library } from '#lib/library.ts';
  import { parseBackup, type ImportStart } from '#lib/library-import.ts';
  import { explain } from '#lib/client/errors.ts';
  import Modal from './Modal.svelte';
  import ImportOption from './ImportOption.svelte';
  import ImportReview from './ImportReview.svelte';

  let {
    start,
    close,
    back,
  }: {
    start: ImportStart;
    close: () => void;
    back?: () => void;
  } = $props();

  type Source = 'guest' | 'local' | 'pixland' | 'file';
  const titles = {
    guest: '此浏览器的记录',
    local: '旧版浏览器数据',
    pixland: '旧版 Pixland 账号',
    file: '备份文件',
  };
  const app = context();
  const user = app.user;
  const target = untrack(() => user.account);
  const savedLogin = hasPixlandLogin();
  const destination = target?.email ?? '仅当前浏览器';
  const lastErase = untrack(() => user.data.lastErase);
  const cleared = $derived(lastErase !== user.data.lastErase);
  const same = $derived(
    !cleared && target?.id === user.account?.id && target?.device === user.account?.device,
  );
  const waiting = $derived(target && (user.pending || user.issue || user.syncing));
  const guestHint = $derived(
    collected(user.data.guest).length + ' 件收藏，' + user.data.guest.history.length + ' 条浏览记录',
  );

  let source = $state<Source | null>(untrack(() => (start === 'pixland' ? 'pixland' : null)));
  let preview = $state.raw<Library>();
  let username = $state('');
  let password = $state('');
  let manual = $state(!savedLogin);
  let file = $state<File>();
  let busy = $state(false);
  let error = $state('');
  let done = $state(false);
  let request: AbortController | undefined;

  const stage = $derived(!same ? 'changed' : done ? 'done' : preview ? 'review' : source || 'options');
  const title = $derived(
    stage === 'changed'
      ? cleared
        ? '记录已清空'
        : '账号已更改'
      : stage === 'done'
        ? '已合并记录'
        : stage === 'review'
          ? '确认迁移内容'
          : source
            ? titles[source]
            : start === 'welcome'
              ? '带回你的旧记录'
              : '导入与备份',
  );

  function cancelRead() {
    request?.abort();
    request = undefined;
    password = '';
  }
  onDestroy(cancelRead);
  onMount(() => {
    // This route is entered directly only after an explicit migration action.
    if (start === 'pixland' && savedLogin && app.online) void read(true);
  });
  $effect(() => {
    if (!same) {
      cancelRead();
      preview = file = undefined;
      username = '';
    }
  });

  function choose(next: Source | null) {
    cancelRead();
    busy = done = false;
    error = username = '';
    file = undefined;
    source = next;
    preview = next === 'guest' ? user.data.guest : undefined;
    manual = !savedLogin;
    if (next === 'pixland' && savedLogin && app.online) void read(true);
  }

  function previous() {
    if (preview && source !== 'guest') {
      preview = undefined;
      error = username = '';
      file = undefined;
    } else {
      choose(null);
    }
  }

  function selectFile(next?: File) {
    error = '';
    file = next;
    if (next && (!next.size || next.size > 24_000_000)) {
      file = undefined;
      error = next.size ? '备份文件不能超过 24 MB。' : '备份文件为空。';
    }
  }

  async function read(saved = false) {
    if (busy || !same || !user.ready) return;
    busy = true;
    error = '';
    const { signal } = (request = new AbortController());
    try {
      let data: Library | undefined;
      if (source === 'pixland') {
        if (saved) {
          const result = await importSavedPixland(signal);
          if (signal.aborted) return;
          username = result.username;
          data = result.data;
        } else {
          data = await importPixland(username, password, signal);
        }
      } else if (source === 'file' && file) {
        const text = await file.text();
        if (signal.aborted) return;
        data = parseBackup(text);
      } else if (source === 'local') {
        data = await readLocalLegacy();
        if (!data) throw new Error('no_local_records');
      }
      if (!signal.aborted && same) preview = data;
    } catch (cause) {
      if (signal.aborted) return;
      // Transient outages don't invalidate the saved login. Keep the
      // one-click retry available without asking for the password again.
      if (
        saved &&
        cause instanceof Error &&
        ['legacy_invalid_session', 'legacy_not_found', 'import_failed'].includes(cause.message)
      )
        manual = true;
      error = explain(cause, source === 'pixland' ? explain('legacy_unavailable') : '无法打开这份备份。');
    } finally {
      if (!signal.aborted) {
        password = '';
        busy = false;
        request = undefined;
      }
    }
  }

  async function merge(changes: Library) {
    if (busy || !same || !preview) return;
    busy = true;
    error = '';
    try {
      await user.importRecords(target, changes, lastErase);
      preview = file = undefined;
      username = '';
      done = true;
    } catch (cause) {
      error = explain(cause);
    } finally {
      busy = false;
    }
  }
</script>

{#key stage}
  <Modal {title} {close} back={!same || done || (busy && preview) ? undefined : source ? previous : back}>
    <div class="stack">
      {#if !same}
        <p role="alert">
          {cleared
            ? explain('records_changed')
            : '其他窗口更改了登录状态。请重新打开导入页，核对接收记录的账号。'}
        </p>
        <button class="btn primary" onclick={close}>关闭导入页</button>
      {:else if done}
        <div class="result" role="status">
          <Check size={36} strokeWidth={1.65} class="color" />
          <strong>
            {!target ? '已保存到当前浏览器' : waiting ? '已保存在本机，等待同步' : '已同步到邮箱账号'}
          </strong>
          {#if target}<p>{destination}</p>{/if}
          <p class="muted">
            现在有 {user.favorites.length} 件收藏，{user.library.history.length} 条浏览记录。
          </p>
        </div>
        {#if waiting}
          <p class="help">{user.issue || '联网后会继续同步。请在同步完成后再退出登录。'}</p>
          <button
            class="btn"
            disabled={user.syncing || !app.online || !!app.settings.syncMaintenance}
            onclick={() => user.sync()}
          >
            重试同步
          </button>
        {/if}
        <button class="btn primary big" onclick={close}>完成</button>
        <button class="text" onclick={() => choose(null)}>继续从其他来源导入</button>
      {:else}
        {#if !user.persistent}<p class="danger" role="alert">{explain('storage_unavailable')}</p>{/if}
        {#if preview && source}
          <dl>
            <div>
              <dt>来源</dt>
              <dd>
                {source === 'pixland'
                  ? 'Pixland ' + username.trim()
                  : source === 'file'
                    ? file?.name
                    : titles[source]}
              </dd>
            </div>
            <div>
              <dt>合并到</dt>
              <dd>{destination}</dd>
            </div>
          </dl>
          <ImportReview data={preview} saving={busy} commit={merge} />
          {#if source === 'pixland' && savedLogin && !manual}
            <button
              class="text"
              disabled={busy}
              onclick={() => {
                previous();
                manual = true;
              }}
            >
              使用其他用户名
            </button>
          {/if}
          <button class="text" disabled={busy} onclick={() => choose(null)}>换个来源</button>
        {:else if !source}
          {#if start === 'welcome'}
            <div>
              <p class="signed"><Check size={18} class="color" />已登录 <strong>{destination}</strong></p>
              <p class="help">旧版 Pixland 没有绑定邮箱。选择来源，预览后再决定要合并哪些记录。</p>
            </div>
          {:else}
            <p class="muted">导入到 <strong>{destination}</strong></p>
          {/if}
          <div class="sources">
            {#if target && user.guestHasItems}
              <ImportOption
                icon={Device}
                title={titles.guest}
                hint={guestHint}
                onclick={() => choose('guest')}
              />
            {/if}
            <ImportOption
              icon={Cloud}
              title={titles.pixland}
              hint={savedLogin ? '用本机已登录的 Pixland 直接读取并预览' : '用旧版用户名和密码读取云端记录'}
              onclick={() => choose('pixland')}
            />
            <ImportOption
              icon={Folder}
              title={titles.file}
              hint="从新版 Pixiviz 导出的 JSON 恢复"
              onclick={() => choose('file')}
            />
            {#if start !== 'welcome'}
              <ImportOption
                icon={Restore}
                title={titles.local}
                hint="在原设备和域名重新读取旧数据库"
                onclick={() => choose('local')}
              />
            {/if}
          </div>
          {#if start === 'welcome'}
            <button class="text" onclick={close}>暂不迁移</button>
          {:else}
            <hr class="rule" />
            <button class="btn" onclick={() => exportBackup(user.library)}>
              <Download size={17} />导出当前记录为 JSON
            </button>
            <p class="help">
              文件包含明文收藏和历史，不含密码，请妥善保管。更换域名时，可以先在旧站导出再到新站导入。
            </p>
          {/if}
        {:else}
          <p class="muted">导入到 <strong>{destination}</strong></p>
          {#if source === 'pixland'}
            <p class="help">
              读取时只向 worker.pixland.pwp.app 发送查找标识。旧密码只在本机用于查找和解密，确认合并后才会{target
                ? '同步到新账号'
                : '保存到此浏览器'}。
            </p>
          {/if}
          {#if source === 'pixland' && !manual}
            <p>用本机已登录的 Pixland 直接读取并预览。仅在自己的设备上使用此选项。</p>
            <button class="btn primary big" disabled={busy || !app.online} onclick={() => read(true)}>
              {busy ? '正在读取…' : '读取已登录的 Pixland'}
            </button>
            <button
              class="text"
              disabled={busy}
              onclick={() => {
                error = '';
                manual = true;
              }}
            >
              使用其他用户名
            </button>
          {:else}
            <form
              class="stack"
              onsubmit={(event) => {
                event.preventDefault();
                void read();
              }}
            >
              {#if source === 'file'}
                <label class="file">
                  <Folder size={19} />
                  <span class="ellipsis">{file?.name || '选择备份文件'}</span>
                  <input
                    required
                    aria-label="选择备份文件"
                    accept=".json,application/json"
                    type="file"
                    disabled={busy}
                    onchange={(event) => selectFile(event.currentTarget.files?.[0])}
                  />
                </label>
                <p class="help">仅支持新版 Pixiviz 导出的 JSON，最大 24 MB。文件只在此浏览器中读取。</p>
              {:else if source === 'local'}
                <p>重新检查此浏览器的旧版收藏和历史。原始数据库会保留，换过设备或域名时请使用备份文件。</p>
              {:else}
                <label class="field">
                  旧版用户名<input
                    class="input"
                    required
                    autocomplete="off"
                    autocapitalize="none"
                    spellcheck="false"
                    bind:value={username}
                    readonly={busy}
                  />
                </label>
              {/if}
              {#if source === 'pixland'}
                <label class="field">
                  旧版密码
                  <input
                    class="input"
                    type="password"
                    required
                    bind:value={password}
                    autocomplete="off"
                    readonly={busy}
                  />
                </label>
              {/if}
              <button
                class="btn primary big"
                disabled={busy || (source === 'pixland' && !app.online) || (source === 'file' && !file)}
              >
                {busy ? '正在读取…' : '读取记录'}
              </button>
            </form>
          {/if}
          {#if source === 'pixland' && !app.online}<p class="help">当前离线，可以使用本地备份。</p>{/if}
        {/if}
        {#if error}<p class="danger" role="alert">{error}</p>{/if}
        {#if source && !preview}
          {#if source === 'pixland' && target && user.guestHasItems && (error || !app.online)}
            <ImportOption
              icon={Device}
              title={titles.guest}
              hint={guestHint}
              onclick={() => choose('guest')}
              disabled={busy}
            />
          {/if}
          {#if source !== 'file'}
            <button class="link" disabled={busy} onclick={() => choose('file')}>改用备份文件</button>
          {/if}
        {/if}
      {/if}
    </div>
  </Modal>
{/key}

<style>
  .sources {
    display: grid;
    gap: 12px;
  }
  .signed {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 8px;
    flex-wrap: wrap;
  }
  .signed strong {
    min-width: 0;
  }
  .result {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 8px;
    padding-block: 10px;
    overflow-wrap: anywhere;
  }
  .result strong {
    font-size: 18px;
  }
  .result p {
    max-width: 100%;
  }
  dl {
    margin: 0;
    display: grid;
    gap: 8px;
    font-size: 14px;
  }
  dl div {
    display: grid;
    grid-template-columns: 4em minmax(0, 1fr);
    gap: 12px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  @media (max-height: 685px) {
    .stack {
      gap: 13px;
    }
    .sources {
      gap: 9px;
    }
  }
  .file {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 10px;
    padding: 20px 16px;
    min-width: 0;
    border: 1px dashed var(--muted);
    background: var(--soft);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    font-size: 15px;
    font-weight: 550;
    cursor: pointer;
  }
  .file:focus-within,
  .file:hover {
    box-shadow: var(--a-focus-ring);
    border-color: var(--accent);
  }
  .file input {
    position: absolute;
    width: 100%;
    height: 100%;
    inset: 0;
    opacity: 0;
    cursor: pointer;
  }
</style>
