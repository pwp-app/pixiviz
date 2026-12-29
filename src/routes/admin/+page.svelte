<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import Back from '@lucide/svelte/icons/chevron-left';
  import Refresh from '@lucide/svelte/icons/refresh-cw';
  import Trash from '@lucide/svelte/icons/trash-2';
  import { context } from '#lib/client/site.svelte.ts';
  import type { Announcement, AnnouncementCommand } from '#lib/directory.ts';
  import { explain } from '#lib/client/errors.ts';
  import Picker from '#lib/ui/Picker.svelte';
  import Empty from '#lib/ui/Empty.svelte';

  const app = context();
  const user = app.user;
  const blank = (): Announcement => ({
    id: '',
    title: '',
    content: '',
    footer: '',
    published: false,
    expires: 0,
    updated: 0,
    revision: 0,
  });
  const format = (n: number) =>
    new Date(n).toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const periods = [
    { value: '0', text: '长期显示' },
    { value: '1', text: '1 天后自动下架' },
    { value: '7', text: '7 天后自动下架' },
    { value: '30', text: '30 天后自动下架' },
  ];
  let posts = $state.raw<Announcement[]>([]);
  let draft = $state(blank());
  let active = $state('');
  let initial = $state(true);
  let loading = $state(false);
  let period = $state('0');
  let issue = $state('');
  let removing = $state(false);
  let discard = $state<() => void>();
  let editor = $state<HTMLElement>();
  let field = $state<HTMLInputElement>();
  let showEditor = $state(false);
  let disposed = false;
  const current = $derived(posts.find((item) => item.id === draft.id));
  const dirty = $derived(
    draft.title !== (current?.title ?? '') ||
      draft.content !== (current?.content ?? '') ||
      draft.footer !== (current?.footer ?? '') ||
      period !== (current?.expires ? 'keep' : '0'),
  );
  const available = $derived(user.admin && active === user.account?.device);
  const expired = $derived(!!draft.expires && period === 'keep' && draft.expires <= app.now);
  const disabled = $derived(loading || !app.online || !draft.title.trim() || !draft.content.trim());
  const expiryOptions = $derived(
    draft.expires ? [{ value: 'keep', text: '保留至 ' + format(draft.expires) }, ...periods] : periods,
  );
  const status = (item: Announcement) =>
    !item.published ? '草稿' : item.expires && item.expires <= app.now ? '已到期' : '已发布';

  function choose(item = blank(), focus = false) {
    draft = { ...item };
    period = item.expires ? 'keep' : '0';
    issue = '';
    discard = undefined;
    removing = false;
    showEditor = focus;
    if (focus)
      void tick().then(() => {
        field?.focus({ preventScroll: true });
        if (matchMedia('(max-width:760px)').matches) editor?.scrollIntoView({ block: 'start' });
      });
  }
  function change(next: () => void) {
    if (loading) return;
    if (dirty) {
      discard = next;
      removing = false;
      showEditor = true;
      void tick().then(() => editor?.scrollIntoView({ block: 'nearest' }));
    } else next();
  }
  async function run(command: AnnouncementCommand) {
    if (!available || loading) return;
    loading = true;
    issue = '';
    discard = undefined;
    try {
      const result = await user.announcements(command);
      if (disposed || !available) return;
      const latest =
        command.op === 'create'
          ? result.find((item) => !posts.some((post) => post.id === item.id))
          : result.find((item) => item.id === draft.id);
      posts = result;
      choose(latest || result[0]);
      if (command.op !== 'list') {
        app.notify(
          command.op === 'remove'
            ? '公告已删除'
            : command.post.published
              ? '公告已发布'
              : command.post.id && !latest?.published
                ? '已保存为草稿'
                : '草稿已保存',
        );
        void app.checkNotices(true);
      }
    } catch (error) {
      issue = explain(error);
    } finally {
      loading = false;
    }
  }
  function save(published: boolean) {
    if (disabled || (expired && published)) return;
    const expires =
      period === 'keep' ? draft.expires : period === '0' ? 0 : Date.now() + Number(period) * 86400000;
    void run({ op: draft.id ? 'update' : 'create', post: { ...draft, published, expires } });
  }
  onMount(() => {
    void (async () => {
      await user.open();
      await user.sync();
      if (disposed) return;
      active = user.account?.device || '';
      if (available) await run({ op: 'list' });
      initial = false;
    })();
    return () => {
      disposed = true;
    };
  });
</script>

<svelte:head><title>公告管理 | Pixiviz</title><meta name="robots" content="noindex,nofollow" /></svelte:head>

<div class="wrap">
  <div class="heading">
    <h1>公告管理</h1>
    {#if available && !initial}
      <div class="actions">
        <button
          aria-label="重新加载公告"
          class="icon"
          disabled={loading || !app.online}
          onclick={() => change(() => void run({ op: 'list' }))}
        >
          <Refresh size={18} class={loading ? 'spin' : ''} />
        </button>
        <button
          class="btn primary"
          disabled={loading || posts.length >= 50}
          onclick={() => change(() => choose(blank(), true))}
        >
          <Plus size={17} />新建公告
        </button>
      </div>
    {/if}
  </div>
  {#if initial}
    <p class="muted" role="status">正在读取公告…</p>
  {:else if !available}
    <Empty title="管理面板不可用" message={user.issue || '请使用管理员账号登录后再试。'} home />
  {:else}
    {#if issue}<p class="danger warning" role="alert">{issue}</p>{/if}
    {#if !app.online}<p class="warning muted">当前离线，恢复网络后可继续编辑。</p>{/if}
    <div class={['desk', { editing: showEditor }]}>
      <section class="index" aria-label="公告列表">
        <div class="count">
          <h2>全部公告</h2>
          <small class="muted">{posts.length} / 50</small>
        </div>
        {#each posts as post (post.id)}
          <button
            class="entry"
            disabled={loading}
            aria-current={draft.id === post.id ? 'true' : undefined}
            onclick={() => {
              if (post.id === draft.id) showEditor = true;
              else change(() => choose(post, true));
            }}
          >
            <strong class="ellipsis">{post.title}</strong>
            <span class="ellipsis muted">{post.content}</span>
            <small>
              <span class={status(post) === '已发布' ? 'color' : 'muted'}>{status(post)}</span>
              <time class="muted" datetime={new Date(post.updated).toISOString()}>
                {format(post.updated)}
              </time>
            </small>
          </button>
        {:else}
          <p class="help empty">还没有公告。保存草稿后，可以在这里继续编辑。</p>
        {/each}
        {#if posts.length >= 50}<p class="help">已达到上限，请删除不再需要的公告。</p>{/if}
      </section>
      <section class="editor stack" bind:this={editor} aria-label="编辑公告">
        <div class="editor-top">
          {#if posts.length}
            <button class="icon return" aria-label="返回公告列表" onclick={() => (showEditor = false)}>
              <Back size={20} />
            </button>
          {/if}
          <h2>{draft.id ? '编辑公告' : '新建公告'}</h2>
          {#if draft.id}
            <button
              aria-label="删除公告"
              class="icon danger"
              disabled={loading}
              onclick={() => {
                discard = undefined;
                removing = true;
              }}
            >
              <Trash size={17} />
            </button>
          {/if}
        </div>
        {#if removing || discard}
          <div class="confirm" role="alert">
            <p>{removing ? '要永久删除这条公告吗？发布中的公告也会下架。' : '要放弃当前未保存的修改吗？'}</p>
            <div class="actions">
              <button
                class="btn"
                disabled={loading}
                onclick={() => {
                  removing = false;
                  discard = undefined;
                }}
              >
                取消
              </button>
              <button
                class="btn danger"
                disabled={loading || !app.online}
                onclick={() => {
                  if (removing) void run({ op: 'remove', post: { ...draft } });
                  else {
                    const next = discard;
                    discard = undefined;
                    next?.();
                  }
                }}
              >
                {removing ? '确认删除' : '放弃修改'}
              </button>
            </div>
          </div>
        {/if}
        <label class="field">
          标题
          <input
            class="input"
            bind:this={field}
            bind:value={draft.title}
            disabled={loading}
            maxlength="100"
            placeholder="用一句话概括变化"
          />
        </label>
        <label class="field">
          正文
          <textarea
            class="input"
            bind:value={draft.content}
            disabled={loading}
            maxlength="1200"
            rows="7"
            placeholder="写清影响范围和读者需要做的事"></textarea>
        </label>
        <div class="subfields">
          <label class="field">
            署名或补充说明
            <input
              class="input"
              bind:value={draft.footer}
              disabled={loading}
              maxlength="120"
              placeholder="可选"
            />
          </label>
          <div class="field">
            显示期限
            <Picker
              label="显示期限"
              value={period}
              items={expiryOptions}
              onchange={(value) => (period = value)}
              disabled={loading}
            />
          </div>
        </div>
        <p class="help">
          {expired ? '公告已到期，重新发布前请选择新的显示期限。' : '发布或更新后，读者会看到未读提示。'}
        </p>
        <div class="save">
          <button class="btn" {disabled} onclick={() => save(false)}>
            {draft.published ? '下架并转为草稿' : '保存草稿'}
          </button>
          <button
            class="btn primary"
            disabled={disabled || expired || (draft.published && !dirty)}
            onclick={() => save(true)}
          >
            {draft.published ? '更新公告' : '发布公告'}
          </button>
        </div>
      </section>
    </div>
  {/if}
</div>

<style>
  .wrap {
    max-width: 1120px;
  }
  .desk {
    display: grid;
    grid-template-columns: minmax(240px, 1fr) minmax(0, 2fr);
    gap: clamp(24px, 4vw, 68px);
    align-items: start;
  }
  .index {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 7px;
  }
  .entry,
  .editor,
  .confirm {
    border-radius: var(--a-radius-lg);
  }
  .count,
  .editor-top,
  .entry small,
  .save,
  .confirm {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .count {
    padding: 6px 12px 12px;
  }
  h2 {
    font-size: 18px;
  }
  .entry {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    text-align: left;
    padding: 16px;
    border: 1px solid transparent;
  }
  .entry:hover {
    background: var(--soft);
  }
  .entry[aria-current] {
    background: var(--tint);
    border-color: var(--primary-18);
    box-shadow: var(--edge-shadow);
  }
  .entry > span {
    font-size: 14px;
  }
  .entry small {
    margin-top: 6px;
  }
  .editor {
    padding: clamp(16px, 3vw, 28px);
    border: 1px solid var(--line);
    box-shadow: var(--control-shadow);
    background: var(--surface);
  }
  .editor-top h2 {
    flex: 1;
  }
  .subfields {
    display: grid;
    grid-template-columns: 1fr minmax(214px, 1fr);
    gap: 16px;
    align-items: end;
  }
  .field {
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
  }
  textarea {
    resize: vertical;
    line-height: 1.7;
    min-height: 125px;
  }
  .save {
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .save .btn {
    min-height: 44px;
  }
  .confirm {
    flex-wrap: wrap;
    background: var(--tint);
    padding: 16px;
    line-height: 1.65;
    font-size: 14px;
  }
  .empty {
    padding: 48px 20px;
    text-align: center;
  }
  .return {
    display: none;
  }
  .warning {
    margin-bottom: 20px;
  }
  @media (max-width: 760px) {
    .desk {
      display: flex;
      flex-direction: column;
      gap: 12px;
      align-items: stretch;
    }
    .desk.editing .index,
    .desk:not(.editing) .index:has(.entry) + .editor,
    .index:not(:has(.entry)) {
      display: none;
    }
    .return {
      display: grid;
    }
    .subfields {
      gap: 14px;
      grid-template-columns: minmax(0, 1fr);
    }
    .editor {
      gap: 14px;
      background: transparent;
      box-shadow: none;
      border: none;
      padding: 0;
    }
    .editor-top:not(:has(.return)) {
      display: none;
    }
    textarea {
      height: clamp(116px, 16svh, 168px);
      min-height: 112px;
    }
    .save .btn {
      flex: 1;
      padding-inline: 8px;
    }
  }
</style>
