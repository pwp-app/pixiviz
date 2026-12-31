import { risky } from '#core/safety/metadata.ts';
import { array, isObject, plain, positive, record, type Artwork } from '#core/contracts.ts';
import { illustrationUrl, portraitUrl, validBlurHash } from '#core/images.ts';

export type Tile = Pick<
  Artwork,
  'id' | 'title' | 'user' | 'image_urls' | 'type' | 'width' | 'height' | 'page_count' | 'rank'
>;
export type Saved = Tile & { at: number };
export type Library = {
  version: 2;
  history: Saved[];
  folders: Record<string, Saved[]>;
  cleared: number;
  // Only the encrypted account snapshot carries conflict metadata.
  clock?: number;
  removed?: Record<string, number>;
};
export type Change =
  | { kind: 'view'; item: Saved }
  | { kind: 'clear'; before: number }
  | { kind: 'forget'; id: number; at?: number }
  | { kind: 'save'; folder: string; item: Saved }
  | { kind: 'remove'; folder?: string; id: number; at?: number; savedAt?: number }
  | { kind: 'merge'; data: Library };

export const HISTORY_LIMIT = 200;
export const FOLDER_LIMIT = 500;
export const emptyLibrary = (): Library => ({
  version: 2,
  history: [],
  folders: { default: [] },
  cleared: 0,
});

export function folderName(value: string) {
  const name = value.trim();
  if (!name || name.length > 50 || Object.hasOwn(Object.prototype, name) || name === 'prototype')
    throw new Error('invalid_folder');
  return name;
}

function millis(time: unknown) {
  const n = positive(time);
  return n < 1e11 ? n * 1000 : Math.min(n, 8640000000000000);
}

export function snapshot(value: unknown, at = Date.now()): Saved {
  const item = record(value);
  const user = record(item.user);
  const urls = record(item.image_urls);
  const id = positive(item.id);
  if (!id || id > 999999999999999 || risky(item)) throw new Error('invalid_artwork');
  const medium =
    illustrationUrl(urls.medium, id) ||
    illustrationUrl(urls.large, id) ||
    illustrationUrl(urls.square_medium, id);
  return {
    id,
    at,
    title: plain(item.title, 160) || '作品 ' + id,
    width: positive(item.width) || 1,
    height: positive(item.height) || 1,
    type: item.type === 'ugoira' || item.type === 'manga' ? item.type : 'illust',
    page_count: positive(item.page_count) || 1,
    user: {
      id: positive(user.id),
      name: plain(user.name, 100) || '未知画师',
      account: '',
      profile_image_urls: { medium: portraitUrl(record(user.profile_image_urls).medium) },
    },
    image_urls: {
      medium,
      large: illustrationUrl(urls.large, id) || medium,
      ...(validBlurHash(urls.blurhash) ? { blurhash: urls.blurhash } : {}),
    },
  };
}

function sorted(list: Saved[]) {
  const recent = list.sort((a, b) => b.at - a.at);
  const seen = new Set<number>();
  return recent.filter(({ id }) => !seen.has(id) && seen.add(id));
}

export function parseLibrary(value: unknown): Library {
  const source = record(value);
  if (!Array.isArray(source.history) && !isObject(source.folders) && !isObject(source.collection))
    throw new Error('invalid_backup');
  if ('version' in source && source.version !== 2) throw new Error('invalid_backup');
  const pictures = record(source.picData);
  function parse(list: unknown) {
    const items: Saved[] = [];
    for (const entry of array(list)) {
      const item = record(entry);
      const id = positive(item.id ?? item.i);
      if (!id) continue;
      // Both the old index and its referenced picture can carry rating flags.
      // A broken index must not relabel a different picture as safe.
      if (item.i && (risky(item) || !isObject(pictures[id]) || positive(item.i) !== id)) continue;
      const picture = record(pictures[id]);
      if (item.i && picture.id != null && positive(picture.id) !== id) continue;
      const data = item.i ? { ...picture, id } : item;
      const time = millis(item.at ?? item.o ?? item._otime ?? item._ctime ?? item.t);
      try {
        // Unknown times sort last. Using the current time on each parse would
        // revive older records after an explicit clear and defeat deduplication.
        items.push(snapshot(data, time));
      } catch {
        /* omit invalid or restricted records */
      }
    }
    return sorted(items);
  }
  const library = emptyLibrary();
  library.cleared = millis(source.cleared ?? source.lastHistoryClear);
  library.history = parse(source.history)
    .filter((x) => !library.cleared || x.at > library.cleared)
    .slice(0, HISTORY_LIMIT);
  const folders = record(source.folders ?? source.collection);
  for (const [key, items] of Object.entries(folders)) {
    const name = folderName(key);
    library.folders[name] = sorted([...(library.folders[name] || []), ...parse(items)]);
  }
  return library;
}

// File imports and legacy records must never supply account deletion markers.
export function parseSyncedLibrary(value: unknown): Library {
  const library = parseLibrary(value);
  const { clock, removed } = record(value);
  if (clock !== undefined) {
    if (!Number.isSafeInteger(clock) || Number(clock) < 0) throw new Error('invalid_library');
    library.clock = Number(clock);
  }
  if (removed !== undefined) {
    if (!isObject(removed)) throw new Error('invalid_library');
    library.removed = {};
    for (const [key, time] of Object.entries(removed)) {
      if (
        !/^(?:h:\d+|f:\d+(?::[\s\S]{1,50})?)$/.test(key) ||
        !Number.isSafeInteger(time) ||
        Number(time) <= 0
      )
        throw new Error('invalid_library');
      library.removed[key] = Number(time);
    }
  }
  return library;
}

const historyKey = (id: number) => 'h:' + id;
const favoriteKey = (id: number, name?: string) => 'f:' + id + (name ? ':' + name : '');

function removedAt(library: Library, id: number, folder: string) {
  return Math.max(library.removed?.[favoriteKey(id)] ?? -1, library.removed?.[favoriteKey(id, folder)] ?? -1);
}

// Stamp once in the local write transaction. Replays must keep this time,
// including after a lost response, and observed edits must precede new ones.
export function stampChange(current: Library, change: Change, now: number): Change {
  const at = Math.max(now, (current.clock ?? 0) + 1, current.cleared + 1);
  switch (change.kind) {
    case 'view':
    case 'save':
      return { ...change, item: { ...change.item, at } };
    case 'clear':
      return { ...change, before: Math.max(at, current.history[0]?.at ?? 0) };
    case 'forget': {
      const viewed = current.history.find((item) => item.id === change.id);
      return { ...change, at: Math.max(at, viewed?.at ?? 0) };
    }
    case 'remove': {
      // Pre-upgrade devices and imported items may have a fast wall clock.
      // A removal must at least cover the record the reader actually saw.
      const lists = change.folder ? [current.folders[change.folder] ?? []] : Object.values(current.folders);
      let savedAt = 0;
      for (const list of lists)
        savedAt = Math.max(savedAt, list.find((item) => item.id === change.id)?.at ?? 0);
      return { ...change, at: Math.max(at, savedAt), ...(change.folder ? { savedAt } : {}) };
    }
    case 'merge':
      return change;
  }
}

export function changeTime(change: Change) {
  switch (change.kind) {
    case 'view':
    case 'save':
      return change.item.at;
    case 'clear':
      return change.before;
    case 'forget':
    case 'remove':
      return change.at;
    case 'merge':
      return undefined;
  }
}

export const activeHistory = (library: Library) =>
  library.cleared ? library.history.filter((item) => item.at > library.cleared) : library.history;

export const collected = (library: Library) => sorted(Object.values(library.folders).flat());
export const hasItems = (library: Library) =>
  library.history.length > 0 || Object.values(library.folders).some((items) => items.length > 0);

function folderLabel(name: string, index: number) {
  if (index === 0) return name;
  const suffix = '（导入 ' + (index + 1) + '）';
  const base = name === 'default' ? '默认收藏夹' : name;
  return base.slice(0, 50 - suffix.length).replace(/[\ud800-\udbff]$/, '') + suffix;
}

// An import can combine two full folders. Keep the original entries and
// put additional ones in a named continuation instead of silently dropping
// them. Replaying an import must not produce another copy of that folder.
function mergeFolder(library: Library, name: string, items: Saved[]) {
  const { folders } = library;
  const label = (index: number) => folderLabel(name, index);
  const seen = new Set<number>();
  for (let i = 0; folders[label(i)]; i++) {
    for (const item of folders[label(i)]) seen.add(item.id);
  }
  const fresh = items.filter(
    (item) => item.at > removedAt(library, item.id, name) && !seen.has(item.id) && seen.add(item.id),
  );
  for (let i = 0, at = 0; at < fresh.length; i++) {
    const key = label(i);
    const existing = folders[key] || [];
    const available = FOLDER_LIMIT - existing.length;
    if (available < 1) continue;
    const batch = fresh
      .slice(at, at + available)
      .filter((item) => item.at > removedAt(library, item.id, key));
    if (batch.length) folders[key] = sorted([...existing, ...batch]);
    at += available;
  }
}

// Changes are replayable after a concurrent cloud write. The operations specify
// the desired state, so a retry cannot accidentally toggle a favorite back on.
export function applyChange(
  current: Library,
  change: Change,
  mode: 'local' | 'replay' | 'guest' = 'guest',
): Library {
  const library = { ...current, folders: { ...current.folders } };
  const time = changeTime(change);
  if (mode !== 'guest' && time) library.clock = Math.max(current.clock ?? 0, time);
  function remember(key: string, time: number | undefined) {
    if (time && time > (library.removed?.[key] ?? 0)) library.removed = { ...library.removed, [key]: time };
  }
  if (change.kind === 'clear' || change.kind === 'merge') {
    // Clear markers belong to their source. Importing a guest or Pixland
    // backup must never clear the destination account's existing history.
    if (change.kind === 'clear') {
      library.cleared = Math.max(library.cleared, change.before);
      if (current.removed)
        library.removed = Object.fromEntries(
          Object.entries(current.removed).filter(
            ([key, at]) => !key.startsWith('h:') || at > library.cleared,
          ),
        );
    }
    const incoming =
      change.kind === 'merge'
        ? activeHistory(change.data).filter(
            (item) => item.at > (current.removed?.[historyKey(item.id)] ?? -1),
          )
        : [];
    library.history = sorted([...current.history, ...incoming])
      .filter((item) => !library.cleared || item.at > library.cleared)
      .slice(0, HISTORY_LIMIT);
    if (change.kind === 'merge') {
      for (const [name, items] of Object.entries(change.data.folders)) {
        mergeFolder(library, folderName(name), items);
      }
    }
  } else if (change.kind === 'view') {
    if (change.item.at > Math.max(library.cleared, current.removed?.[historyKey(change.item.id)] ?? 0))
      library.history = sorted([change.item, ...current.history]).slice(0, HISTORY_LIMIT);
  } else if (change.kind === 'forget') {
    if (change.at && change.at <= library.cleared) return library;
    remember(historyKey(change.id), change.at);
    library.history = current.history.filter(
      (item) => item.id !== change.id || item.at > (change.at ?? Infinity),
    );
  } else if (change.kind === 'save') {
    const name = folderName(change.folder);
    if (change.item.at <= removedAt(current, change.item.id, name)) return library;
    const items = current.folders[name] ?? [];
    if (items.length >= FOLDER_LIMIT && !items.some((item) => item.id === change.item.id)) {
      if (mode !== 'replay') throw new Error('folder_full');
      // Another device filled the last slot after this save was accepted.
      mergeFolder(library, name, [change.item]);
      return library;
    }
    library.folders[name] = sorted([change.item, ...items]);
  } else {
    remember(favoriteKey(change.id, change.folder), change.at);
    // A save accepted locally may have moved to a continuation while its
    // upload was in flight. Follow only that exact copy on a queued undo.
    let target = change.folder;
    if (target && change.savedAt !== undefined && !current.folders[target]?.some((x) => x.id === change.id)) {
      for (let i = 1; ; i++) {
        const label = folderLabel(target, i);
        const entries = current.folders[label];
        if (!entries) break;
        if (entries.some((x) => x.id === change.id && x.at === change.savedAt)) {
          target = label;
          remember(favoriteKey(change.id, target), change.at);
          break;
        }
      }
    }
    for (const [name, items] of Object.entries(current.folders)) {
      if (!target || target === name)
        library.folders[name] = items.filter(
          (item) => item.id !== change.id || item.at > (change.at ?? Infinity),
        );
    }
  }
  return library;
}
