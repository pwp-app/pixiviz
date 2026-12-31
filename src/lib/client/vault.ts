import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { record } from '#core/contracts.ts';
import {
  emptyLibrary,
  applyChange,
  changeTime,
  parseSyncedLibrary,
  stampChange,
  type Change,
  type Library,
} from '#lib/library.ts';
import { unsealKey, decrypt, encrypt, encryptedLength, MAX_LIBRARY_LENGTH } from './crypto';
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
  clockOffset?: number;
  lastCommit?: string;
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
  serverTime?: number;
};
export interface Store extends DBSchema {
  profile: { key: 'current'; value: Vault };
}

// One opaque queue position per recent writer, never the device credential.
const MAX_COMMIT_IDS = 64;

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
  delete state.clockOffset;
  delete state.lastCommit;
  state.pending = [];
  state.syncedAt = 0;
}

function replay(library: Library, pending: Vault['pending'], syncedAt: number) {
  // Older queues lack deletion times. Use the last known local event as a
  // lower bound instead of making an old deletion look new on every retry.
  let previous = syncedAt || 1;
  for (let { change } of pending) {
    if ((change.kind === 'remove' || change.kind === 'forget') && !change.at)
      change = { ...change, at: previous };
    previous = changeTime(change) ?? previous;
    library = applyChange(library, change, 'replay');
  }
  return library;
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
    const db = await openDB<Store>('pixiviz-v2', 1, {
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
    });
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
      const stamped = stampChange(state.synced, change, Date.now() + (state.clockOffset ?? 0));
      const next = applyChange(state.synced, stamped, 'local');
      if (change.kind === 'merge' && encryptedLength(next) > MAX_LIBRARY_LENGTH) throw new Error('too_large');
      state.synced = next;
      state.pending.push({ uid: crypto.randomUUID(), change: stamped });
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
        delete state.lastCommit;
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
      if (retry) await new Promise((resolve) => setTimeout(resolve, (50 + Math.random() * 100) * retry));
      const local = await this.latest();
      if (!local.account || local.account.id !== owner) throw new Error('account_changed');
      const account = local.account;
      const started = Date.now();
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
      if (
        !Number.isSafeInteger(remote.revision) ||
        !Number.isSafeInteger(remote.resetRevision) ||
        remote.resetRevision < 0 ||
        remote.resetRevision > remote.revision ||
        (remote.library !== null && !remote.library)
      )
        throw new Error('sync_unavailable');
      if (remote.revision < local.revision) continue;
      const offset = remote.serverTime
        ? remote.serverTime - Math.round((started + Date.now()) / 2)
        : undefined;
      const reset = remote.resetRevision > local.revision;
      const pending = reset ? [] : local.pending;
      const key = remote.library || pending.length ? await this.#key(account) : undefined;
      let library = emptyLibrary();
      let commits: string[] = [];
      if (remote.library) {
        try {
          const payload = record(await decrypt(key!, owner, remote.revision, remote.library));
          library = parseSyncedLibrary(payload);
          if (Array.isArray(payload.commits))
            commits = payload.commits
              .slice(0, MAX_COMMIT_IDS)
              .filter((id) => typeof id === 'string' && id.length === 36);
        } catch {
          throw new Error('invalid_ciphertext');
        }
      } else if (remote.revision && remote.revision !== remote.resetRevision)
        throw new Error('invalid_ciphertext');
      let revision = remote.revision;
      // Each upload covers a prefix of this device's queue. Keep its last UID
      // inside the ciphertext so a lost response cannot reapply a batch after
      // another device changed the folder layout or evicted older history.
      const accepted = pending.findLastIndex((op) => commits.includes(op.uid));
      const tail = pending.at(-1)?.uid;
      if (tail && accepted < pending.length - 1) {
        library = replay(library, pending.slice(accepted + 1), local.syncedAt);
        const previous = pending[accepted]?.uid ?? local.lastCommit;
        const heads = [tail, ...commits.filter((uid) => uid !== previous)].slice(0, MAX_COMMIT_IDS);
        let encrypted = await encrypt(key!, owner, revision + 1, { ...library, commits: heads });
        // Each extra UUID in the JSON list costs 39 bytes (52 base64 chars).
        // Drop the oldest acknowledgements first if close to the upload limit.
        if (encrypted.length > MAX_LIBRARY_LENGTH) {
          const excess = Math.ceil((encrypted.length - MAX_LIBRARY_LENGTH) / 52);
          const payload = excess < heads.length ? { ...library, commits: heads.slice(0, -excess) } : library;
          encrypted = await encrypt(key!, owner, revision + 1, payload);
        }
        if (encrypted.length > MAX_LIBRARY_LENGTH) throw new Error('too_large');
        try {
          const result = await request<{ revision: number }>('library', 'PUT', {
            id: owner,
            device: account.device,
            resetRevision: remote.resetRevision,
            revision,
            library: encrypted,
          });
          if (result.revision !== revision + 1) throw new Error('sync_unavailable');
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
        if (Number.isSafeInteger(offset)) state.clockOffset = offset;
        // A different device may have cleared the library while this one
        // was offline. Even pending changes pre-dating the wipe must go.
        if (state.revision < remote.resetRevision) {
          state.lastErase = crypto.randomUUID();
          delete state.lastCommit;
        } else if (tail) state.lastCommit = tail;
        state.pending =
          state.revision < remote.resetRevision ? [] : state.pending.filter((op) => !ack.has(op.uid));
        state.synced = replay(library, state.pending, state.syncedAt);
        state.revision = revision;
        state.syncedAt = Date.now();
      });
      return { vault, deleted: false, admin: remote.role === 'admin' };
    }
    throw new Error('revision_conflict');
  }
}
