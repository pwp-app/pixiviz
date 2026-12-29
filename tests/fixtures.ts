import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { Database } from '../core/pixiv/token';
import type { Artwork } from '../core/contracts';
import { install } from '../core/safety/filter';

install(new WebAssembly.Module(Uint8Array.from(readFileSync('core/safety/filter.wasm'))));

export function database(t?: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  t?.after(() => sqlite.close());
  for (const file of readdirSync('migrations')
    .filter((s) => s.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync('migrations/' + file, 'utf8'));
  }
  const DB: Database = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {
        bind: (...args) => ({
          async first<T>() {
            return (statement.get(...args) as T | undefined) ?? null;
          },
          async all<T>() {
            return { results: statement.all(...args) as T[] };
          },
          async run() {
            return { meta: { changes: Number(statement.run(...args).changes) } };
          },
        }),
      };
    },
  };
  return { DB, sqlite };
}

export const pagePath = (id: number) => '/img/2026/07/01/10/30/02/' + id;
export const master = (id: number) => '/img-master' + pagePath(id) + '_p0_master1200.jpg';
export function art(id: number, options: Partial<Artwork> = {}): Artwork {
  const large = 'https://i.pximg.net' + master(id);
  return {
    id,
    title: '湖上 ' + id,
    type: 'illust',
    user: { id: id + 10000, account: 'paint', name: '画师 ' + id, profile_image_urls: { medium: '' } },
    image_urls: { medium: 'https://i.pximg.net/c/480x960' + master(id), large },
    width: 1200,
    height: 900,
    page_count: 1,
    create_date: '2026-07-01T00:15:00+09:00',
    tags: [{ name: '湖' }, { name: '水彩' }],
    caption: '湖畔的树',
    meta_single_page: { original_image_url: 'https://i.pximg.net/img-original' + pagePath(id) + '_p0.jpg' },
    meta_pages: [],
    restrict: 0,
    x_restrict: 0,
    sanity_level: 2,
    ...options,
  };
}

export function local(path: string, options: RequestInit = {}) {
  return new Request('https://gallery.test' + path, options);
}

export const mock =
  (send: (url: URL, init: RequestInit) => Response | Promise<Response>): typeof fetch =>
  async (input, init) =>
    send(new URL(input instanceof Request ? input.url : String(input)), init || {});
