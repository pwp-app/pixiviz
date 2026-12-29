<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Eraser from '@lucide/svelte/icons/eraser';
  import Device from '@lucide/svelte/icons/hard-drive';
  import Remove from '@lucide/svelte/icons/user-round-x';
  import Mail from '@lucide/svelte/icons/mail';
  import type { EraseTarget } from '#lib/identity.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { explain } from '#lib/client/errors.ts';
  import { collected } from '#lib/library.ts';
  import ImportOption from './ImportOption.svelte';
  import Modal from './Modal.svelte';

  let { close, back, backup }: { close: () => void; back?: () => void; backup: () => void } = $props();
  const app = context();
  const user = app.user;
  const owner = untrack(() => user.account);
  const same = $derived(user.account?.id === owner?.id && user.account?.device === owner?.device);
  const titles = { guest: '清空本机访客记录', library: '清空账号记录', account: '注销账号' };
  let target = $state<EraseTarget | 'guest'>();
  let legacy = $state(false);
  let error = $state('');
  let busy = $state(false);
  let challenge = $state('');
  let code = $state('');
  let field = $state<HTMLInputElement>();
  let remaining = $state(0);
  let timer: ReturnType<typeof setInterval>;
  let disposed = false;
  onDestroy(() => {
    disposed = true;
    clearInterval(timer);
  });
  function reset() {
    target = undefined;
    legacy = false;
    error = challenge = code = '';
    clearInterval(timer);
    remaining = 0;
  }
  async function send() {
    if (!owner || !target || target === 'guest' || !same || busy || remaining) return;
    busy = true;
    error = '';
    try {
      const result = await user.eraseCode(owner, target);
      if (disposed || !same) return;
      challenge = result.challenge;
      code = '';
      remaining = result.resendIn;
      const deadline = Date.now() + remaining * 1000;
      clearInterval(timer);
      timer = setInterval(() => {
        remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        if (!remaining) clearInterval(timer);
      }, 1000);
      await tick();
      field?.focus();
    } catch (cause) {
      error = explain(cause);
    } finally {
      busy = false;
    }
  }

  async function erase() {
    if (!target || !same || busy) return;
    busy = true;
    error = '';
    try {
      if (target === 'guest') {
        await user.clearGuest(owner, legacy);
      } else {
        if (!owner || !challenge || !/^\d{6}$/.test(code)) return;
        await user.erase(owner, target, { challenge, code });
      }
      if (!disposed) close();
      app.notify(
        target === 'guest'
          ? '已清空本机访客记录'
          : target === 'account'
            ? '账号已注销，已退出所有设备'
            : '已清空账号收藏和历史',
      );
    } catch (cause) {
      error = explain(cause);
      if (cause instanceof Error && cause.message === 'revision_conflict') await user.sync();
    } finally {
      busy = false;
    }
  }
</script>

{#key target}
  <Modal
    title={!same && !busy ? '账号已更改' : target ? titles[target] : '数据管理'}
    {close}
    back={busy || !same ? undefined : target ? reset : back}
  >
    <div class="stack">
      {#if !same && !busy}
        <p role="alert">登录状态已更改，请重新打开数据管理，确认要操作的账号。</p>
        <button class="btn" onclick={close}>关闭窗口</button>
      {:else if !target}
        {#if owner}
          <div>
            <strong>{owner.email}</strong>
            <p class="help">{user.favorites.length} 件收藏，{user.library.history.length} 条浏览记录</p>
          </div>
          <ImportOption
            icon={Eraser}
            title={titles.library}
            hint="删除收藏夹和历史，保留登录账号"
            onclick={() => (target = 'library')}
          />
          <ImportOption
            icon={Remove}
            title={titles.account}
            hint="删除邮箱账号和所有同步记录，退出所有设备"
            onclick={() => (target = 'account')}
          />
          <hr class="rule" />
        {/if}
        <ImportOption
          icon={Device}
          title={titles.guest}
          hint={'未登录时的 ' +
            collected(user.data.guest).length +
            ' 件收藏和 ' +
            user.data.guest.history.length +
            ' 条浏览记录'}
          onclick={() => (target = 'guest')}
        />
        <div class="export">
          <button class="link" onclick={backup}>先导出当前记录</button>
          <p class="help">JSON 文件含明文收藏和历史，请妥善保管。</p>
        </div>
      {:else if target === 'guest'}
        <p>将永久删除此浏览器在未登录时保存的收藏夹和浏览历史。邮箱账号和其他设备不受影响。</p>
        <label class="check">
          <input type="checkbox" bind:checked={legacy} disabled={busy} />
          同时移除旧版本机记录和 Pixland 登录信息
        </label>
        <p class="help">旧版 Pixland 云端内容和已下载到设备的文件都会保留。</p>
        <div class="choices">
          <button class="btn" onclick={reset} disabled={busy}>取消</button>
          <button class="btn destroy" onclick={erase} disabled={busy}>确认清空访客记录</button>
        </div>
      {:else if owner}
        <strong>{owner.email}</strong>
        {#if target === 'account'}
          <p>
            将永久删除邮箱账号、同步密钥、收藏夹和浏览历史，并退出所有设备。以后用这个邮箱登录会创建新账号。
          </p>
        {:else}
          <p>将永久清空这个账号的所有收藏夹和浏览历史。账号和登录状态会保留。</p>
        {/if}
        <p class="help">
          此操作无法撤销。其他设备重新联网同步后会移除旧记录，包括尚未同步的修改。本机访客记录、旧版 Pixland
          和已导出的文件不受影响。
        </p>
        {#if user.pending}<p class="danger">本机有 {user.pending} 项尚未同步的修改，也将被删除。</p>{/if}
        {#if !app.mail || app.settings.syncMaintenance || !app.online}
          <p class="help">
            {!app.online
              ? '请联网后再操作。'
              : app.settings.syncMaintenance || '此站点暂时无法发送验证邮件。'}
          </p>
        {:else if !challenge}
          <button class="btn big" disabled={busy || user.syncing} onclick={send}>
            <Mail size={18} />{busy ? '正在发送…' : '发送' + titles[target] + '验证码'}
          </button>
        {:else}
          <label class="field">
            六位验证码
            <input
              class="input"
              bind:this={field}
              bind:value={code}
              inputmode="numeric"
              pattern={'[0-9]{6}'}
              maxlength="6"
              autocomplete="one-time-code"
              readonly={busy}
              placeholder="000000"
            />
          </label>
          <div class="retry">
            <span class="help">验证码 10 分钟内有效</span>
            <button class="link" disabled={busy || remaining > 0} onclick={send}>
              {remaining ? remaining + ' 秒后可重发' : '重新发送'}
            </button>
          </div>
          <div class="choices">
            <button class="btn" onclick={reset} disabled={busy}>取消</button>
            <button
              class="btn destroy"
              disabled={busy || user.syncing || !/^\d{6}$/.test(code)}
              onclick={erase}
            >
              {busy ? '正在删除…' : '确认' + titles[target]}
            </button>
          </div>
        {/if}
      {/if}
      {#if error}<p class="danger" role="alert">{error}</p>{/if}
    </div>
  </Modal>
{/key}

<style>
  p,
  .check {
    line-height: 1.75;
  }
  .export {
    text-align: center;
  }
  strong {
    overflow-wrap: anywhere;
  }
  .choices {
    display: grid;
    grid-template-columns: 1fr 2fr;
    gap: 12px;
  }
  .choices button {
    min-height: 46px;
  }
  .destroy {
    background: #bb2846;
    color: white;
    box-shadow: var(--primary-shadow);
  }
  .destroy:hover {
    background: #a4203c;
  }
  .retry {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: -10px;
  }
  .input {
    text-align: center;
    font:
      550 23px/1.4 ui-monospace,
      monospace;
    letter-spacing: 0.3em;
  }
</style>
