import type { Users } from '#core/contracts.ts';
import type { Tile } from '#lib/library.ts';

// SvelteKit persists snapshots into sessionStorage. Only serialize an opaque
// handle there. Large lists, search results and keywords stay in this tab's
// memory and expire quickly, including after a history navigation.
export class NavigationCache<T> {
  #entries = new Map<string, { value: T; expires: number; size: number }>();
  constructor(private readonly maxSize: number) {}

  save(value: T, size: number) {
    if (size <= 0 || size > this.maxSize) return;
    const key = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const time = Date.now();
    this.#entries.set(key, { value, expires: time + 300_000, size });
    let total = 0;
    let count = 0;
    for (const [id, entry] of [...this.#entries].reverse()) {
      if (entry.expires <= time || total + entry.size > this.maxSize || count >= 8) {
        this.#entries.delete(id);
      } else {
        total += entry.size;
        count++;
      }
    }
    return key;
  }
  take(key: unknown) {
    if (typeof key !== 'string') return;
    const entry = this.#entries.get(key);
    this.#entries.delete(key);
    if (entry && entry.expires > Date.now()) return entry.value;
  }
}

export const feeds = new NavigationCache<{ items: Tile[]; current: number; more: boolean }>(6400);
export const authors = new NavigationCache<{ active: string; pages: Users[] }>(800);
