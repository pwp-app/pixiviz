<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Refresh from '@lucide/svelte/icons/refresh-cw';
  import Mail from '@lucide/svelte/icons/mail';
  import Restore from '@lucide/svelte/icons/archive-restore';
  import ImportOption from './ImportOption.svelte';
  import type { ImportStart } from '#lib/library-import.ts';
  import { get, set } from '#lib/client/settings.ts';
  import { hasPixlandLogin } from '#lib/client/legacy.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import { normalizeEmail } from '#lib/identity.ts';
  import { explain } from '#lib/client/errors.ts';
  let {
    startImport,
    manage,
    close,
  }: { startImport: (step: ImportStart) => void; manage: () => void; close: () => void } = $props();
  const guideSeen = 'pixiviz-import-intro-v2';
  const savedLogin = hasPixlandLogin();
  const app = context();
  const user = app.user;
  let auth = $state(false);
  let email = $state('');
  let code = $state('');
  let challenge = $state('');
  let remaining = $state(0);
  let migrate = $state(false);
  let addressField = $state<HTMLInputElement>();
  let busy = $state(false);
  let error = $state('');
  let discard = $state(false);
  let field = $state<HTMLInputElement>();
  let timer: ReturnType<typeof setInterval>;
  let disposed = false;
  onDestroy(() => {
    disposed = true;
    clearInterval(timer);
  });

  async function send() {
    const address = normalizeEmail(email);
    if (!address) {
      error = explain('invalid_email');
      return;
    }
    if (busy || remaining) return;
    busy = true;
    error = '';
    try {
      const result = await user.code(address);
      if (disposed) return;
      email = address;
      challenge = result.challenge;
      code = '';
      const deadline = Date.now() + result.resendIn * 1000;
      remaining = result.resendIn;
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
  async function submit() {
    if (busy) return;
    if (!challenge) return send();
    busy = true;
    error = '';
    try {
      const reauth = auth;
      const created = await user.login(email, challenge, code);
      if (disposed) return;
      code = challenge = '';
      auth = false;
      if (user.issue) return;
      const firstVisit = !get(guideSeen) && (user.guestHasItems || savedLogin);
      if (!reauth && (migrate || created || firstVisit)) {
        set(guideSeen, '1');
        startImport(migrate ? 'pixland' : 'welcome');
      } else {
        close();
        app.notify('已登录');
      }
    } catch (cause) {
      error = explain(cause);
    } finally {
      busy = false;
    }
  }
  async function logout() {
    error = '';
    busy = true;
    try {
      await user.logout(discard);
      if (disposed) return;
      close();
      app.notify('已退出登录');
    } catch (cause) {
      error = explain(cause);
    } finally {
      busy = false;
    }
  }
  function change() {
    challenge = code = error = '';
    remaining = 0;
    clearInterval(timer);
  }
</script>

<div class="stack">
  {#if app.settings.syncMaintenance}<p class="help">{app.settings.syncMaintenance}</p>{/if}
  {#if user.account && !auth && !challenge}
    <div class="person">
      <div class="avatar">{user.account.email[0].toUpperCase()}</div>
      <div class="ellipsis">
        <strong>{user.account.email}</strong>
        <p class="help">{user.favorites.length} 件收藏，{user.library.history.length} 条浏览记录</p>
      </div>
    </div>
    {#if user.issue}
      <p class="danger" role="alert">{user.issue}</p>
      <button
        class="btn"
        onclick={() => {
          email = user.account?.email || '';
          auth = true;
        }}
      >
        重新登录
      </button>
    {:else}
      <small class="muted" role="status">
        {user.pending
          ? user.pending + ' 项修改待同步'
          : user.data.syncedAt
            ? '上次同步 ' + new Date(user.data.syncedAt).toLocaleString('zh-CN')
            : '等待同步'}
      </small>
    {/if}
    <button
      class="btn primary"
      onclick={() => user.sync()}
      disabled={user.syncing || !app.online || !!app.settings.syncMaintenance}
    >
      <Refresh size={16} class={user.syncing ? 'spin' : ''} />{user.syncing ? '正在同步' : '立即同步'}
    </button>
    <ImportOption
      icon={Restore}
      title="迁移旧版 Pixland 记录"
      hint={savedLogin
        ? '用本机已登录的 Pixland 直接读取，预览后再合并'
        : '使用旧版用户名和密码找回收藏和历史'}
      onclick={() => startImport('pixland')}
      disabled={busy}
    />
    {#if user.admin}<a href="/admin" class="btn" data-sveltekit-preload-data="off" onclick={close}>
        管理面板
      </a>{/if}
    <div class="account-actions">
      <button class="text" onclick={() => startImport('menu')} disabled={busy}>导入与备份</button>
      <button class="text" onclick={manage} disabled={busy}>数据管理</button>
    </div>
    {#if user.pending}
      <label class="check">
        <input type="checkbox" bind:checked={discard} />已备份，退出时放弃尚未同步的修改
      </label>
    {/if}
    <p class="help">
      退出后会移除这台设备上的邮箱账号副本和登录凭据，恢复未登录时的收藏和历史。{#if savedLogin}旧版 Pixland
        的登录信息仍会保留。{/if}
    </p>
    <button
      class="text danger"
      disabled={busy || user.syncing || (!!user.pending && !discard)}
      onclick={logout}
    >
      退出登录
    </button>
  {:else}
    {#if app.mail}
      <form
        class="stack"
        onsubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {#if !challenge}
          {#if migrate}
            <p>先验证接收记录的邮箱。旧版 Pixland 没有绑定邮箱。</p>
            <p class="help">
              {savedLogin
                ? '验证后会直接读取本机已登录的 Pixland，无需再输旧密码。预览后由你决定是否合并。'
                : '验证后可用旧版用户名和密码读取记录。'}
            </p>
          {:else}
            <p class="muted">通过邮箱登录，同步你的收藏夹和浏览历史。</p>
          {/if}
          <label class="field">
            邮箱地址
            <input
              required
              class="input"
              name="email"
              type="email"
              bind:this={addressField}
              bind:value={email}
              readonly={auth || busy}
              autocomplete="email"
              autocapitalize="none"
              maxlength="254"
              placeholder="name@example.com"
            />
          </label>
          <button
            class="btn primary big"
            disabled={!user.ready || busy || !!app.settings.syncMaintenance || !app.online}
          >
            <Mail size={18} />{busy ? '正在发送…' : '获取验证码'}
          </button>
          <p class="help">
            {app.settings.registration
              ? '首次验证通过后会自动创建 Pixiviz 账号。'
              : '暂时仅支持已有账号登录。'}请在共用设备上使用后退出。
          </p>
        {:else}
          <p>验证码已发送至 <strong>{email}</strong>，10 分钟内有效。</p>
          <label class="field">
            六位验证码
            <input
              class="input otp"
              bind:this={field}
              required
              inputmode="numeric"
              name="code"
              pattern={'[0-9]{6}'}
              minlength="6"
              maxlength="6"
              autocomplete="one-time-code"
              bind:value={code}
              placeholder="000000"
            />
          </label>
          {#if migrate}
            <p class="help">验证后继续迁移 Pixland 记录。确认合并前，旧数据不会上传。</p>
          {:else if user.guestHasItems && !auth}
            <p class="help">本机收藏和历史会独立保留。登录后可以选择要合并的记录。</p>
          {/if}
          <button class="btn primary big" disabled={busy || !app.online || code.length !== 6}>
            {busy ? '正在验证…' : '登录并同步'}
          </button>
          <div class="resend">
            <button type="button" class="text" disabled={busy || remaining > 0} onclick={send}>
              {remaining ? remaining + ' 秒后可重发' : '重新发送'}
            </button>
            {#if !auth}<button type="button" class="text" disabled={busy} onclick={change}>
                换个邮箱
              </button>{/if}
          </div>
        {/if}
      </form>
    {:else}
      <p>此站点尚未启用邮件登录。收藏和历史会保存在当前浏览器。</p>
    {/if}
    {#if auth}<button
        class="text"
        onclick={() => {
          change();
          auth = false;
        }}
      >
        返回账号
      </button>
    {:else if !challenge}
      {#if migrate}
        <button class="text" disabled={busy} onclick={() => (migrate = false)}>只登录，暂不迁移</button>
      {:else}
        <ImportOption
          icon={Restore}
          title="迁移旧版 Pixland 记录"
          hint={!app.mail
            ? savedLogin
              ? '用本机已登录的 Pixland 直接读取并预览'
              : '读取并合并到此浏览器'
            : savedLogin
              ? '用本机已登录的 Pixland 迁移，验证邮箱后直接预览'
              : '登录后用旧版用户名和密码找回收藏和历史'}
          disabled={busy || !user.ready}
          onclick={() => {
            if (!app.mail) return startImport('pixland');
            migrate = true;
            addressField?.focus();
          }}
        />
      {/if}
    {/if}
  {/if}
  {#if !app.online}<p class="help">恢复网络后即可登录和同步。</p>{/if}
  {#if error}<p class="danger" role="alert">{error}</p>{/if}
</div>

<style>
  .account-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .account-actions button {
    min-height: 40px;
  }
  .person,
  .resend {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .resend {
    justify-content: space-between;
  }
  .avatar {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 54px;
    aspect-ratio: 1;
    background: var(--tint);
    box-shadow: var(--control-shadow);
    border-radius: 50%;
    color: var(--accent);
    font: 650 24px/1 system-ui;
  }
  .otp {
    text-align: center;
    font:
      520 23px/1.35 ui-monospace,
      monospace;
    letter-spacing: 0.35em;
  }
</style>
