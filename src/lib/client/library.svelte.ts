import { collected, hasItems, snapshot, type Change, type Library, type Tile } from '#lib/library.ts';
import type { EraseTarget } from '#lib/identity.ts';
import type { AnnouncementCommand } from '#lib/directory.ts';
import { blank, Storage, type Account, type EraseConfirmation } from './vault';
import { explain } from './errors';
import { prepareFilter } from './safety';

function transient(error: unknown) {
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (['TimeoutError', 'AbortError'].includes(error.name) ||
        ['revision_conflict', 'sync_unavailable', 'timeout', 'rate_limited'].includes(error.message)))
  );
}

export class UserLibrary {
  #storage = new Storage();
  #timer?: ReturnType<typeof setTimeout>;
  #busy?: Promise<void>;
  #failures = 0;
  #adminDevice = $state('');
  #closed = false;
  #notify: (message: string) => void;
  #start?: Promise<void>;
  data = $state.raw(blank());
  ready = $state(false);
  persistent = $state(true);
  syncing = $state(false);
  issue = $state('');
  account = $derived(this.data.account);
  admin = $derived(!!this.#adminDevice && this.account?.device === this.#adminDevice);
  library = $derived(this.account ? this.data.synced : this.data.guest);
  favorites = $derived(collected(this.library));
  ids = $derived(new Set(this.favorites.map((item) => item.id)));
  pending = $derived(this.data.pending.length);
  guestHasItems = $derived(hasItems(this.data.guest));

  constructor(notify: (message: string) => void) {
    this.#notify = notify;
  }

  open() {
    this.#start ??= this.#initialize();
    return this.#start;
  }
  async #initialize() {
    try {
      await Promise.all([prepareFilter(), this.#storage.connect(() => void this.refresh())]);
      try {
        this.data = await this.#storage.migrate();
      } catch {
        this.#notify('旧版记录读取失败，原始数据已保留。可在设置中重试。');
        await this.refresh();
      }
    } catch {
      this.persistent = false;
      this.#notify('浏览器存储不可用，收藏和历史仅保留至关闭页面。');
    }
    this.ready = true;
    if (this.#closed) this.#storage.close();
    else void this.sync();
  }

  async refresh() {
    const previous = this.account?.id;
    this.data = await this.#storage.latest();
    if (previous !== this.account?.id || !this.pending) {
      this.issue = '';
      this.#failures = 0;
      this.#cancelTimer();
    }
  }

  async edit(change: Change) {
    await this.open();
    this.data = await this.#storage.change(this.account?.id, change);
    this.schedule();
  }

  async view(item: Tile) {
    try {
      await this.open();
      await this.edit({ kind: 'view', item: snapshot(item) });
    } catch (error) {
      this.#notify(explain(error));
    }
  }

  async toggle(item: Tile, folder?: string) {
    await this.open();
    const saved = folder
      ? this.library.folders[folder]?.some((entry) => entry.id === item.id)
      : this.ids.has(item.id);
    try {
      await this.edit(
        saved
          ? { kind: 'remove', id: item.id, folder }
          : { kind: 'save', folder: folder || 'default', item: snapshot(item) },
      );
      this.#notify(saved ? '已取消收藏' : '已加入收藏夹');
    } catch (error) {
      this.#notify(explain(error));
    }
  }

  async code(email: string) {
    await this.open();
    if (!this.persistent) throw new Error('storage_unavailable');
    if (!navigator.onLine) throw new Error('offline');
    return this.#storage.code(email);
  }
  async login(email: string, challenge: string, code: string) {
    await this.open();
    if (!this.persistent) throw new Error('storage_unavailable');
    if (!navigator.onLine) throw new Error('offline');
    await this.#busy;
    const { vault, created } = await this.#storage.login(email, challenge, code);
    this.data = vault;
    this.issue = '';
    await this.sync();
    if (vault.account?.device !== this.account?.device) throw new Error('account_changed');
    return created;
  }
  async importRecords(target: Account | undefined, data: Library, lastErase?: string) {
    await this.open();
    await this.#busy;
    if (!this.persistent) throw new Error('storage_unavailable');
    this.data = await this.#storage.change(target?.id, { kind: 'merge', data }, target?.device, lastErase);
    if (target) await this.sync();
  }
  async logout(discard = false) {
    if (!this.account) return;
    await this.#busy;
    this.data = await this.#storage.logout(this.account.id, discard);
    this.#cancelTimer();
    this.issue = '';
  }

  async clearGuest(account: Account | undefined, legacy: boolean) {
    await this.open();
    this.data = await this.#storage.clearGuest(account, legacy);
  }

  async eraseCode(account: Account, target: EraseTarget) {
    if (!navigator.onLine) throw new Error('offline');
    return this.#storage.eraseCode(account, target);
  }
  async erase(account: Account, target: EraseTarget, proof: EraseConfirmation) {
    if (!navigator.onLine) throw new Error('offline');
    this.#cancelTimer();
    await this.#busy;
    const run = async () => {
      this.data = await this.#storage.erase(account, target, proof);
      this.issue = '';
      if (!this.account) this.#adminDevice = '';
    };
    if (navigator.locks) await navigator.locks.request('pixiviz-sync', run);
    else await run();
  }
  async announcements(command: AnnouncementCommand) {
    if (!this.account || !this.admin) throw new Error('admin_required');
    try {
      return await this.#storage.announcements(this.account, command);
    } catch (error) {
      if (
        error instanceof Error &&
        ['admin_required', 'session_expired', 'account_changed'].includes(error.message)
      )
        this.#adminDevice = '';
      throw error;
    }
  }

  #cancelTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  schedule(delay = 1200) {
    // Keep the first deadline even while the reader keeps browsing.
    if (this.#closed || !this.account || this.#timer || !navigator.onLine) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.sync();
    }, delay);
  }
  sync() {
    if (this.#busy) return this.#busy;
    const owner = this.account?.id;
    if (this.#closed || !owner || !navigator.onLine) return Promise.resolve();
    this.#cancelTimer();
    this.syncing = true;
    this.issue = '';
    const run = async () => {
      const result = await this.#storage.exchange(owner);
      this.#failures = 0;
      this.data = result.vault;
      this.#adminDevice = result.admin ? this.account?.device || '' : '';
      if (result.deleted) this.#notify('账号已注销，已移除此设备上的账号记录。');
    };
    this.#busy = (navigator.locks ? navigator.locks.request('pixiviz-sync', run) : run())
      .catch((error) => {
        this.#adminDevice = '';
        if (owner !== this.account?.id) return;
        if (transient(error)) {
          const delay = Math.min(30000, 1500 * 2 ** Math.min(5, this.#failures++));
          this.schedule(delay * (1 + Math.random() * 0.25));
          if (error instanceof Error && error.message === 'revision_conflict' && this.pending) return;
          this.issue = '暂时无法同步，稍后会自动重试。';
          return;
        }
        this.issue = explain(error, '连接失败，稍后会重试同步。');
      })
      .finally(() => {
        this.#busy = undefined;
        this.syncing = false;
        if (!this.issue && this.pending) this.schedule();
      });
    return this.#busy;
  }

  close() {
    this.#closed = true;
    this.#cancelTimer();
    this.#storage.close();
  }
}
