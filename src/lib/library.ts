import { risky } from '#core/safety/metadata.ts';
import { array, isObject, plain, positive, record, type Artwork } from '#core/contracts.ts';
import { illustrationUrl, portraitUrl, validBlurHash } from '#core/images.ts';

export type Tile = Pick<
  Artwork,
  'id' | 'title' | 'user' | 'image_urls' | 'type' | 'width' | 'height' | 'page_count' | 'rank'
>;
export type Saved = Tile & { at: number };
export type Library = { version: 2; history: Saved[]; folders: Record<string, Saved[]>; cleared: number };
export type Change =
  | { kind: 'view'; item: Saved }
  | { kind: 'clear'; before: number }
  | { kind: 'forget'; id: number }
  | { kind: 'save'; folder: string; item: Saved }
  | { kind: 'remove'; folder?: string; id: number }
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

export const activeHistory = (library: Library) =>
  library.cleared ? library.history.filter((item) => item.at > library.cleared) : library.history;

export const collected = (library: Library) => sorted(Object.values(library.folders).flat());
export const hasItems = (library: Library) =>
  library.history.length > 0 || Object.values(library.folders).some((items) => items.length > 0);

// An import can combine two full folders. Keep the original entries and
// put additional ones in a named continuation instead of silently dropping
// them. Replaying an import must not produce another copy of that folder.
function mergeFolder(folders: Library['folders'], name: string, items: Saved[]) {
  const label = (index: number) => {
    if (index === 0) return name;
    const suffix = '（导入 ' + (index + 1) + '）';
    const base = name === 'default' ? '默认收藏夹' : name;
    return base.slice(0, 50 - suffix.length).replace(/[\ud800-\udbff]$/, '') + suffix;
  };
  const seen = new Set<number>();
  for (let i = 0; folders[label(i)]; i++) {
    for (const item of folders[label(i)]) seen.add(item.id);
  }
  const fresh = items.filter((item) => !seen.has(item.id) && seen.add(item.id));
  for (let i = 0, at = 0; at < fresh.length; i++) {
    const key = label(i);
    const existing = folders[key] || [];
    const available = FOLDER_LIMIT - existing.length;
    if (available < 1) continue;
    folders[key] = sorted([...existing, ...fresh.slice(at, at + available)]);
    at += available;
  }
}

// Changes are replayable after a concurrent cloud write. The operations specify
// the desired state, so a retry cannot accidentally toggle a favorite back on.
export function applyChange(current: Library, change: Change): Library {
  const library = { ...current, folders: { ...current.folders } };
  if (change.kind === 'clear' || change.kind === 'merge') {
    // Clear markers belong to their source. Importing a guest or Pixland
    // backup must never clear the destination account's existing history.
    if (change.kind === 'clear') library.cleared = Math.max(library.cleared, change.before);
    const incoming = change.kind === 'merge' ? activeHistory(change.data) : [];
    library.history = sorted([...current.history, ...incoming])
      .filter((item) => !library.cleared || item.at > library.cleared)
      .slice(0, HISTORY_LIMIT);
    if (change.kind === 'merge') {
      for (const [name, items] of Object.entries(change.data.folders)) {
        mergeFolder(library.folders, folderName(name), items);
      }
    }
  } else if (change.kind === 'view') {
    if (change.item.at > library.cleared)
      library.history = sorted([change.item, ...current.history]).slice(0, HISTORY_LIMIT);
  } else if (change.kind === 'forget') {
    library.history = current.history.filter((item) => item.id !== change.id);
  } else if (change.kind === 'save') {
    const name = folderName(change.folder);
    const items = current.folders[name] ?? [];
    if (items.length >= FOLDER_LIMIT && !items.some((item) => item.id === change.item.id))
      throw new Error('folder_full');
    library.folders[name] = sorted([change.item, ...items]);
  } else {
    for (const [name, items] of Object.entries(current.folders)) {
      if (!change.folder || change.folder === name)
        library.folders[name] = items.filter((item) => item.id !== change.id);
    }
  }
  return library;
}
