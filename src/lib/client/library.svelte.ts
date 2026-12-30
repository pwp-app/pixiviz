import { collected, hasItems, snapshot, type Change, type Library, type Tile } from '#lib/library.ts';
import type { EraseTarget } from '#lib/identity.ts';
import type { AnnouncementCommand } from '#lib/directory.ts';
import { blank, Storage, type Account, type EraseConfirmation } from './vault';
import { explain } from './errors';

export class UserLibrary {
  #storage = new Storage();
  #timer?: ReturnType<typeof setTimeout>;
  #busy?: Promise<void>;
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
      await this.#storage.connect(() => void this.refresh());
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
    if (previous !== this.account?.id) this.issue = '';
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
    clearTimeout(this.#timer);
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

  schedule() {
    if (this.#closed || !this.account) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.sync(), 1200);
  }
  sync() {
    if (this.#busy) return this.#busy;
    const owner = this.account?.id;
    if (this.#closed || !owner || !navigator.onLine) return Promise.resolve();
    this.syncing = true;
    this.issue = '';
    const run = async () => {
      const result = await this.#storage.exchange(owner);
      this.data = result.vault;
      this.#adminDevice = result.admin ? this.account?.device || '' : '';
      if (result.deleted) this.#notify('账号已注销，已移除此设备上的账号记录。');
    };
    this.#busy = (navigator.locks ? navigator.locks.request('pixiviz-sync', run) : run())
      .catch((error) => {
        this.#adminDevice = '';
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
    clearTimeout(this.#timer);
    this.#storage.close();
  }
}
