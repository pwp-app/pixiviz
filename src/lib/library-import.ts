import { isObject } from '#core/contracts.ts';
import { activeHistory, applyChange, collected, emptyLibrary, parseLibrary, type Library } from './library';

export type ImportStart = 'menu' | 'welcome' | 'pixland';

// File import accepts only the current export format. Legacy index records
// are decoded only from the original browser database and Pixland account.
export function parseBackup(text: string): Library {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('invalid_backup');
  }
  const isList = (value: unknown) =>
    Array.isArray(value) &&
    value.every((entry: unknown) => isObject(entry) && Number.isSafeInteger(entry.id) && !('i' in entry));
  if (
    !isObject(data) ||
    data.version !== 2 ||
    !Number.isSafeInteger(data.cleared) ||
    Number(data.cleared) < 0 ||
    'picData' in data ||
    'collection' in data ||
    !isList(data.history) ||
    !isObject(data.folders) ||
    !Object.values(data.folders).every(isList)
  )
    throw new Error('invalid_backup');
  return parseLibrary(data);
}

// Describe precisely what will survive deduplication, the destination's last
// clear, and the history limit. Use the same replay logic as the sync queue.
export function planImport(current: Library, source: Library, folders: boolean, history: boolean) {
  const selected = emptyLibrary();
  if (folders) selected.folders = source.folders;
  if (history) selected.history = activeHistory(source);

  const beforeClear =
    history && current.cleared ? selected.history.filter((item) => item.at <= current.cleared).length : 0;
  const next = applyChange(current, { kind: 'merge', data: selected });
  const before = new Map(current.history.map((item) => [item.id, item.at]));
  const newHistory = next.history.filter((item) => !before.has(item.id)).length;
  const updated = next.history.filter((item) => before.has(item.id) && before.get(item.id)! < item.at).length;
  const replaced = before.size + newHistory - next.history.length;
  const additions = emptyLibrary();
  additions.history = next.history.filter((item) => (before.get(item.id) ?? -1) < item.at);
  let copies = 0;
  let continuations = 0;
  for (const [name, entries] of Object.entries(next.folders)) {
    const original = current.folders[name] || [];
    if (original === entries) continue;
    const ids = new Set(original.map((item) => item.id));
    const fresh = entries.filter((item) => !ids.has(item.id));
    if (fresh.length) {
      additions.folders[name] = fresh;
      copies += fresh.length;
      if (!(name in current.folders) && !(name in source.folders)) continuations++;
    }
  }
  const favoritesTotal = collected(next).length;
  const newFavorites = favoritesTotal - collected(current).length;
  return {
    result: next,
    additions,
    newHistory,
    beforeClear,
    updated,
    replaced,
    newFavorites,
    copies,
    continuations,
    changed: copies + newHistory + updated > 0,
    historyTotal: next.history.length,
    favoritesTotal,
  };
}
