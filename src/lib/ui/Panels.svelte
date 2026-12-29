<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/chevron-right';
  import ArrowUp from '@lucide/svelte/icons/arrow-up-right';
  import Bell from '@lucide/svelte/icons/bell';
  import User from '@lucide/svelte/icons/user-round';
  import Admin from '@lucide/svelte/icons/panels-top-left';
  import Shield from '@lucide/svelte/icons/shield-check';
  import { exportBackup } from '#lib/client/media.ts';
  import DataManagement from './DataManagement.svelte';
  import Database from '@lucide/svelte/icons/database-backup';
  import Cloud from '@lucide/svelte/icons/cloud';
  import Info from '@lucide/svelte/icons/info';
  import Install from '@lucide/svelte/icons/smartphone';
  import Download from '@lucide/svelte/icons/arrow-down-to-line';
  import X from '@lucide/svelte/icons/x';
  import Retry from '@lucide/svelte/icons/rotate-cw';
  import Heart from '@lucide/svelte/icons/heart';
  import { context, type Panel } from '#lib/client/site.svelte.ts';
  import { set, themes } from '#lib/client/settings.ts';
  import { type Service } from '#lib/api.ts';
  import Modal from './Modal.svelte';
  import Picker from './Picker.svelte';
  import Search from './Search.svelte';
  import Account from './Account.svelte';
  import Import from './Import.svelte';
  import type { ImportStart } from '#lib/library-import.ts';

  const app = context();
  const titles = {
    settings: '设置',
    account: '账号与同步',
    downloads: '下载管理',
    notices: '站点公告',
    install: '安装 Pixiviz',
    import: '导入与备份',
    data: '数据管理',
    privacy: '隐私说明',
    nodes: '服务节点',
    search: '搜索',
  };
  const services: [Service, string][] = [
    ['api', '作品数据'],
    ['images', '图片预览'],
    ['downloads', '原图下载'],
  ];
  const sections = [
    { id: 'account', icon: User },
    { id: 'import', icon: Database },
    { id: 'data', icon: Shield },
    { id: 'downloads', icon: Download },
    { id: 'nodes', icon: Cloud },
    { id: 'notices', icon: Bell },
    { id: 'install', icon: Install },
    { id: 'privacy', icon: Info },
  ] as const;
  const statuses = {
    queued: '排队中',
    active: '下载中',
    done: '已交给浏览器保存',
    failed: '失败',
    cancelled: '已取消',
  };
  const trail = $state<Panel[]>([]);
  let importStart = $state<ImportStart>('menu');
  function show(panel: Panel, start: ImportStart = 'menu') {
    trail.push(app.panel);
    importStart = start;
    app.panel = panel;
  }
  function close() {
    app.panel = null;
  }
  function back() {
    app.panel = trail.pop() ?? null;
  }
  let saved = $state(false);
  let single = $state('');
  let multi = $state('');
  $effect(() => {
    single = app.templates.singleFileName;
    multi = app.templates.multiFileName;
  });
  function save() {
    app.templates = {
      singleFileName: single.trim() || '{title}-{id}',
      multiFileName: multi.trim() || '{title}-{id}-{index}',
    };
    set('download-settings', JSON.stringify(app.templates));
    saved = true;
  }
</script>

{#if app.panel === 'import' && app.user.ready}
  <Import start={importStart} {close} back={trail.length ? back : undefined} />
{:else if app.panel === 'data' && app.user.ready}
  <DataManagement
    {close}
    back={trail.length ? back : undefined}
    backup={() => exportBackup(app.user.library)}
  />
{:else if app.panel}
  {#key app.panel}
    <Modal
      title={titles[app.panel]}
      {close}
      back={trail.length ? back : undefined}
      focus={app.panel === 'search' ? 'input:not([readonly])' : undefined}
    >
      {#if app.panel === 'settings'}
        <div class="stack">
          <div class="seg" aria-label="外观" role="group">
            {#each Object.entries(themes) as [theme, label] (theme)}
              <button
                aria-pressed={app.theme === theme}
                onclick={() => app.preference(theme as keyof typeof themes)}
              >
                {label}
              </button>
            {/each}
          </div>
          {#if app.theme === 'auto'}<span class="help">每天 18 时至次日 6 时使用深色。</span>{/if}
          <div class="menu">
            {#if app.user.admin}
              <a href="/admin" data-sveltekit-preload-data="off" onclick={close}>
                <Admin size={18} />管理面板<small>管理公告</small><ArrowRight size={17} />
              </a>
            {/if}
            {#each sections as entry (entry.id)}
              <button onclick={() => show(entry.id)}>
                <entry.icon size={18} />{titles[entry.id]}
                <small>
                  {entry.id === 'account'
                    ? app.user.account?.email || '未登录'
                    : entry.id === 'notices' && app.unread.length
                      ? app.unread.length + ' 条未读'
                      : ''}
                </small>
                <ArrowRight size={17} />
              </button>
            {/each}
          </div>
          <hr class="rule" />
          <div class="extras">
            {#if app.settings.sponsor}<a href="/sponsor"><Heart size={17} />发电名录</a>{/if}
            {#if app.settings.donation}<a href={app.settings.donation} target="_blank" rel="noreferrer">
                支持本站<ArrowUp size={16} />
              </a>{/if}
            {#if app.settings.github}<a
                href="https://github.com/pwp-app/pixiviz"
                target="_blank"
                rel="noreferrer"
              >
                GitHub<ArrowUp size={16} />
              </a>{/if}
            <a href="/pic/61919630">旧版背景<ArrowRight size={16} /></a>
          </div>
        </div>
      {:else if app.panel === 'search'}
        <div class="stack">
          <Search mobile />
          <p class="help">支持输入作品或画师的数字 ID，也可以粘贴 Pixiv 链接。</p>
        </div>
      {:else if app.panel === 'account'}
        <Account startImport={(step) => show('import', step)} manage={() => show('data')} {close} />
      {:else if app.panel === 'import' || app.panel === 'data'}
        <p role="status">正在打开本机记录…</p>
      {:else if app.panel === 'privacy'}
        <div class="stack copy">
          <h3>浏览与存储</h3>
          <p>
            浏览记录和收藏默认保存在此浏览器。安装后，设备还会暂存应用资源与部分已浏览的缩略图，方便离线访问。在共用设备上请及时清除站点数据。
          </p>
          <h3>服务与审核</h3>
          <p>
            作品数据和图片来自
            Pixiv。访问作品或搜索时，所选节点和上游会收到所需的编号或关键词。站点会过滤成人分级和风险标签。
          </p>
          <p>
            启用智能审核的节点会将作品文字信息和抽中的搜索词交给 OpenRouter
            分类。近期风险较高的请求将增加抽检频率。计数只保留短期匿名标识，不向模型发送账号、IP、同步内容或浏览历史。
          </p>
          <h3>可选同步</h3>
          <p>
            登录后，设备在本地加密收藏和历史再上传。服务器保存邮箱、会话摘要、加密副本和受服务端密钥保护的同步密钥。登录时会向你的邮箱发送一次性验证码。旧版
            Pixland
            没有绑定邮箱。只有你选择读取时，浏览器才会向旧服务发送查找标识和本站域名。旧密码仅在本机使用。导入时可以分别选择收藏和历史，确认后才会合并。在「数据管理」中可清空账号记录、注销账号，或单独清除本机访客记录。
          </p>
          <a class="link" href="https://www.pixiv.net/terms/" target="_blank" rel="noreferrer">
            Pixiv 使用条款<ArrowUp size={16} />
          </a>
        </div>
      {:else if app.panel === 'install'}
        <div class="stack">
          {#if app.installed}<p>你已经在使用独立窗口版 Pixiviz。</p>
          {:else}
            <p>添加到主屏幕后，可以直接打开收藏夹和历史。新作品、原图下载和跨设备同步需要网络。</p>
            {#if app.installEvent}<button
                class="btn primary"
                onclick={async () => {
                  await app.installEvent?.prompt();
                  app.installEvent = undefined;
                }}
              >
                安装应用
              </button>
            {:else}
              <h3>iPhone 与 iPad</h3>
              <p>在 Safari 中点按分享按钮，选择「添加到主屏幕」。</p>
              <h3>Android 与桌面浏览器</h3>
              <p>打开浏览器菜单，选择「安装应用」或「添加到主屏幕」。</p>
            {/if}
          {/if}
        </div>
      {:else if app.panel === 'downloads'}
        <div class="stack">
          {#each app.downloads.jobs as job (job.id)}
            <div class="job">
              <div>
                <span class="ellipsis">{job.name}</span>
                <small class="muted">{job.error || statuses[job.status]}</small>
                {#if job.status === 'active'}<progress
                    value={job.progress || undefined}
                    max="1"
                    aria-label="下载进度"
                  ></progress>{/if}
              </div>
              {#if ['queued', 'active'].includes(job.status)}
                <button class="icon" aria-label="取消下载" onclick={() => app.downloads.cancel(job)}>
                  <X size={18} />
                </button>
              {:else}
                <button class="icon" aria-label="重新下载" onclick={() => app.downloads.retry(job)}>
                  <Retry size={18} />
                </button>
              {/if}
            </div>
          {:else}
            <p class="muted">当前没有下载任务。</p>
          {/each}
          {#if app.downloads.jobs.length}<button class="btn" onclick={() => app.downloads.clear()}>
              清除已结束的任务
            </button>{/if}
          <hr class="rule" />
          <form
            class="stack"
            onsubmit={(event) => {
              event.preventDefault();
              save();
            }}
            oninput={() => (saved = false)}
          >
            <h3>文件命名</h3>
            <label class="field">
              单张作品<input class="input" bind:value={single} maxlength="80" required />
            </label>
            <label class="field">
              多页作品<input class="input" bind:value={multi} maxlength="80" required />
            </label>
            <p class="help">{'支持 {title}、{author}、{id} 和 {index}。扩展名自动添加。'}</p>
            <button class="btn">{saved ? '已保存' : '保存命名规则'}</button>
          </form>
        </div>
      {:else if app.panel === 'nodes'}
        <div class="stack">
          {#each services as [key, label] (key)}
            <div class="field">
              {label}
              <Picker
                {label}
                value={app.choices[key]}
                items={[
                  { value: '', text: '自动选择' },
                  { value: 'local', text: '优先本站' },
                  ...(app.config.services[key] || []).map((node) => {
                    const status = app.nodeStatus(key, node);
                    const note = status === 'cooldown' ? '暂不可用' : status != null ? `${status} ms` : '';
                    return { value: node, text: note ? `${node}  ${note}` : node };
                  }),
                ]}
                onchange={(choice) => app.choose(key, choice)}
              />
            </div>
          {/each}
          <p class="help">
            有多个节点时，自动模式会优先选择响应快的节点，暂时跳过连接失败的节点。账号与同步始终只连接本站。
          </p>
          <div class="actions">
            <small class="muted">Jindan 配置版本 {app.config.revision}</small>
            <button class="link" onclick={() => app.refresh()}>刷新配置</button>
          </div>
          {#each app.config.sites as site (site)}<a class="link" href={site} rel="noreferrer">
              {site}<ArrowUp size={16} />
            </a>{/each}
        </div>
      {/if}
    </Modal>
  {/key}
{/if}

<style>
  .menu {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    margin-inline: -8px;
  }
  .menu :is(button, a),
  .extras a {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 9px;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    text-align: left;
  }
  .menu :is(button, a):hover,
  .extras a:hover {
    background: var(--soft);
  }
  .menu small {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    color: var(--muted);
  }
  .menu :global(svg:last-child) {
    color: var(--muted);
  }
  .extras {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 14px;
    color: var(--muted);
  }
  .extras a {
    padding: 6px;
    gap: 5px;
  }
  .job {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 14px;
  }
  .job > div {
    flex: 1;
    min-width: 0;
  }
  progress {
    width: 100%;
    height: 5px;
    display: block;
    margin-top: 5px;
    accent-color: var(--rose);
  }
  .copy {
    gap: 12px;
    font-size: 14px;
  }
  p {
    line-height: 1.8;
    white-space: pre-wrap;
  }
  h3 + p {
    margin-top: 6px;
  }
  @media (max-width: 440px) {
    .seg > button {
      padding-inline: 6px;
    }
  }
</style>
