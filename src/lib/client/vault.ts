import { prepareFilter } from './safety';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { emptyLibrary, applyChange, type Change, type Library } from '#lib/library.ts';
import { unsealKey, decrypt, encrypt, encryptedLength, MAX_LIBRARY_LENGTH } from './crypto';
import { parseLibrary } from '#lib/library.ts';
import type { EraseTarget, Role } from '#lib/identity.ts';
import type { Announcement, AnnouncementCommand } from '#lib/directory.ts';

export type Account = { id: string; email: string; device: string; receipt?: string };
type Challenge = { challenge: string; expiresIn: number; resendIn: number };
export type EraseConfirmation = { challenge: string; code: string };
export type Vault = {
  guest: Library;
  migrated: boolean;
  lastErase?: string;
  account?: Account;
  synced: Library;
  revision: number;
  pending: { uid: string; change: Change }[];
  syncedAt: number;
};
type ServerVault = {
  id: string;
  email: string;
  role: Role;
  receipt: string;
  library: string | null;
  revision: number;
  resetRevision: number;
};
export interface Store extends DBSchema {
  profile: { key: 'current'; value: Vault };
}

export const blank = (): Vault => ({
  guest: emptyLibrary(),
  migrated: false,
  synced: emptyLibrary(),
  revision: 0,
  pending: [],
  syncedAt: 0,
});

function forgetAccount(state: Vault) {
  delete state.account;
  state.synced = emptyLibrary();
  state.revision = 0;
  state.pending = [];
  state.syncedAt = 0;
}
function ensureDevice(state: Vault, target?: Account) {
  if (state.account?.device !== target?.device || state.account?.id !== target?.id)
    throw new Error('account_changed');
}

async function request<T>(action: string, method = 'GET', body?: unknown, receipt?: string): Promise<T> {
  const response = await fetch('/account/' + action, {
    // WebKit may otherwise suppress Origin on same-origin JSON writes under
    // the document's no-referrer policy. Never include the current path.
    method,
    credentials: 'same-origin',
    mode: 'same-origin',
    referrerPolicy: 'strict-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: {
      'x-pixiviz': '1',
      ...(receipt ? { 'x-pixiviz-receipt': receipt } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json();
  if (!response.ok) {
    if (data.error === 'account_deleted' && (response.status !== 410 || !receipt))
      throw new Error('session_expired');
    throw new Error(data.error || 'sync_unavailable');
  }
  return data;
}

export class Storage {
  #db?: IDBPDatabase<Store>;
  #channel?: BroadcastChannel;
  #local = blank();
  // Storing CryptoKey through structured clone can block the WebKit main
  // thread in ephemeral contexts. Keys never enter the local database.
  #unlocked?: { device: string; key: CryptoKey };

  async #key({ id, device }: Account) {
    if (!device) throw new Error('session_expired');
    if (this.#unlocked?.device === device) return this.#unlocked.key;
    const { vaultKey } = await request<{ vaultKey: string }>('unlock', 'POST', { id, device });
    const key = await unsealKey(vaultKey);
    this.#unlocked = { device, key };
    return key;
  }

  async connect(refresh: () => void) {
    const [, db] = await Promise.all([
      prepareFilter(),
      openDB<Store>('pixiviz-v2', 1, {
        upgrade(db) {
          db.createObjectStore('profile');
        },
        blocking: (_current, _blocked, event) => {
          (event.target as IDBDatabase | null)?.close();
          this.#db = undefined;
        },
        terminated: () => {
          this.#db = undefined;
        },
      }),
    ]);
    this.#db = db;
    if (typeof BroadcastChannel !== 'undefined') {
      this.#channel = new BroadcastChannel('pixiviz:2');
      this.#channel.onmessage = refresh;
    }
  }
  close() {
    this.#unlocked = undefined;
    this.#channel?.close();
    this.#db?.close();
  }
  async latest() {
    const value = this.#db ? (await this.#db.get('profile', 'current')) || blank() : this.#local;
    if (value.account?.device !== this.#unlocked?.device) this.#unlocked = undefined;
    return value;
  }
  async migrate(): Promise<Vault> {
    const current = await this.latest();
    if (current.migrated) return current;
    const { readLocalLegacy } = await import('./legacy');
    const legacy = await readLocalLegacy();
    return this.update((state) => {
      if (!state.migrated && legacy) state.guest = applyChange(state.guest, { kind: 'merge', data: legacy });
      state.migrated = true;
    });
  }

  // Keep each write in a single IDB transaction, with no network or crypto
  // awaits in the transaction. Other tabs see the result only after commit.
  async update(change: (state: Vault) => void) {
    if (!this.#db) {
      const state = structuredClone(this.#local);
      change(state);
      this.#local = state;
      return state;
    }
    const tx = this.#db.transaction('profile', 'readwrite');
    const state = (await tx.store.get('current')) || blank();
    change(state);
    try {
      await Promise.all([tx.store.put(state, 'current'), tx.done]);
    } catch {
      throw new Error('storage_unavailable');
    }
    this.#channel?.postMessage('updated');
    return state;
  }

  change(owner: string | undefined, change: Change, importDevice?: string, lastErase?: string) {
    return this.update((state) => {
      if (change.kind === 'merge' && lastErase !== state.lastErase) throw new Error('records_changed');
      if (owner !== state.account?.id || (change.kind === 'merge' && importDevice !== state.account?.device))
        throw new Error('account_changed');
      if (!state.account) {
        state.guest = applyChange(state.guest, change);
        return;
      }
      const next = applyChange(state.synced, change);
      if (change.kind === 'merge' && encryptedLength(next) > MAX_LIBRARY_LENGTH) throw new Error('too_large');
      state.synced = next;
      state.pending.push({ uid: crypto.randomUUID(), change });
    });
  }

  async code(email: string) {
    if (!globalThis.crypto?.subtle) throw new Error('insecure_context');
    return request<Challenge>('code', 'POST', { email });
  }

  async login(email: string, challenge: string, code: string) {
    const previous = (await this.latest()).account;
    if (previous && previous.email !== email) throw new Error('account_changed');
    const result = await request<Account & { vaultKey: string; created: boolean }>('verify', 'POST', {
      email,
      challenge,
      code,
    });
    const key = await unsealKey(result.vaultKey);
    this.#unlocked = { device: result.device, key };
    // Login establishes the destination only. Local and old Pixland records
    // stay separate until the reader reviews the actual account and confirms.
    const vault = await this.update((state) => {
      ensureDevice(state, previous);
      // Re-registering a deleted address creates a different library. Never
      // carry stale data or an offline queue across that identity boundary.
      if (state.account && state.account.id !== result.id) forgetAccount(state);
      state.account = { id: result.id, email: result.email, device: result.device, receipt: result.receipt };
    });
    return { vault, created: result.created };
  }
  async logout(owner: string, discard: boolean) {
    const current = await this.latest();
    if (current.account?.id !== owner) throw new Error('account_changed');
    if (!discard && current.pending.length) throw new Error('pending');
    await request('logout', 'POST');
    this.#unlocked = undefined;
    return this.update((state) => {
      if (state.account?.id !== owner) throw new Error('account_changed');
      if (!discard && state.pending.length) throw new Error('pending');
      forgetAccount(state);
    });
  }

  async clearGuest(account: Account | undefined, legacy: boolean) {
    ensureDevice(await this.latest(), account);
    if (legacy) {
      const { eraseLocalLegacy } = await import('./legacy');
      await eraseLocalLegacy();
    }
    return this.update((state) => {
      ensureDevice(state, account);
      state.guest = emptyLibrary();
      state.lastErase = crypto.randomUUID();
      state.migrated = true;
    });
  }

  async eraseCode(account: Account, target: EraseTarget) {
    ensureDevice(await this.latest(), account);
    return request<Challenge>('erase-code', 'POST', { id: account.id, device: account.device, target });
  }

  async erase(account: Account, target: EraseTarget, proof: EraseConfirmation) {
    const current = await this.latest();
    ensureDevice(current, account);
    const result = await request<{ deleted: boolean; revision: number }>('erase', 'POST', {
      id: account.id,
      device: account.device,
      revision: current.revision,
      target,
      ...proof,
    });
    if (result.deleted) this.#unlocked = undefined;
    return this.update((state) => {
      ensureDevice(state, account);
      if (result.deleted) forgetAccount(state);
      else if (state.revision < result.revision) {
        state.lastErase = crypto.randomUUID();
        state.synced = emptyLibrary();
        state.revision = result.revision;
        state.pending = [];
        state.syncedAt = Date.now();
      }
    });
  }

  async announcements(account: Account, command: AnnouncementCommand) {
    ensureDevice(await this.latest(), account);
    const result = await request<{ posts: Announcement[] }>('announcements', 'POST', {
      ...command,
      id: account.id,
      device: account.device,
    });
    ensureDevice(await this.latest(), account);
    return result.posts;
  }

  async exchange(owner: string) {
    for (let retry = 0; retry < 3; retry++) {
      const local = await this.latest();
      if (!local.account || local.account.id !== owner) throw new Error('account_changed');
      const account = local.account;
      let remote: ServerVault;
      try {
        remote = await request<ServerVault>('library', 'GET', undefined, account.receipt);
      } catch (error) {
        if (!(error instanceof Error && error.message === 'account_deleted')) throw error;
        this.#unlocked = undefined;
        const vault = await this.update((state) => {
          ensureDevice(state, account);
          forgetAccount(state);
        });
        return { vault, deleted: true, admin: false };
      }
      if (remote.id !== owner) throw new Error('account_changed');
      if (remote.revision < local.revision) throw new Error('revision_conflict');
      const reset = remote.resetRevision > local.revision;
      const pending = reset ? [] : local.pending;
      const key = remote.library || pending.length ? await this.#key(account) : undefined;
      let library = emptyLibrary();
      if (remote.library) {
        try {
          library = parseLibrary(await decrypt(key!, owner, remote.revision, remote.library));
        } catch {
          throw new Error('invalid_ciphertext');
        }
      } else if (remote.revision && remote.revision !== remote.resetRevision)
        throw new Error('invalid_ciphertext');
      let revision = remote.revision;
      if (pending.length) {
        library = pending.reduce((data, op) => applyChange(data, op.change), library);
        const encrypted = await encrypt(key!, owner, revision + 1, library);
        if (encrypted.length > MAX_LIBRARY_LENGTH) throw new Error('too_large');
        try {
          const result = await request<{ revision: number }>('library', 'PUT', {
            id: owner,
            device: account.device,
            resetRevision: remote.resetRevision,
            revision,
            library: encrypted,
          });
          revision = result.revision;
        } catch (error) {
          if (error instanceof Error && error.message === 'revision_conflict') continue;
          throw error;
        }
      }
      const ack = new Set(pending.map((op) => op.uid));
      const vault = await this.update((state) => {
        ensureDevice(state, account);
        if (state.revision > revision) return;
        state.account = { ...account, receipt: remote.receipt };
        // A different device may have cleared the library while this one
        // was offline. Even pending changes pre-dating the wipe must go.
        if (state.revision < remote.resetRevision) state.lastErase = crypto.randomUUID();
        state.pending =
          state.revision < remote.resetRevision ? [] : state.pending.filter((op) => !ack.has(op.uid));
        state.synced = state.pending.reduce((data, op) => applyChange(data, op.change), library);
        state.revision = revision;
        state.syncedAt = Date.now();
      });
      return { vault, deleted: false, admin: remote.role === 'admin' };
    }
    throw new Error('revision_conflict');
  }
}
