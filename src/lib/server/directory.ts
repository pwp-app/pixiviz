import { waitUntil } from 'cloudflare:workers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { edgeCache } from '#core/edge.ts';
import { configured } from './email';
import { origins } from '#jindan';
import { publicDirectory, type Boot, type Site } from '#lib/directory.ts';
import type { Database } from '#core/pixiv/token.ts';
import { bindings } from './bindings';

type Row = { revision: number; payload: string | null; ends_at: number | null };
type CachedConfig = { revision: number; endsAt: number | null; site: Site };

export function siteOrigin(site: Site, url: URL) {
  return site.sites[0] || bindings.SITE_ORIGIN || url.origin;
}

const parsedByDb = new WeakMap<Database, CachedConfig>();
const inflightByDb = new WeakMap<Database, Promise<Boot>>();
const requestBoot = new AsyncLocalStorage<{ pending?: Promise<Boot> }>();

export function withRequestBoot<T>(run: () => Promise<T>): Promise<T> {
  return requestBoot.run({}, run);
}

export function recoveryEndpoint(endpoints: string[]) {
  const value = bindings.JINDAN_RECOVERY_MIRROR?.trim();
  if (!value || endpoints.length >= 8) return;
  try {
    const endpoint = origins([value])[0] + '/jdc';
    if (!endpoints.includes(endpoint)) return endpoint;
  } catch {
    console.warn('Invalid JINDAN_RECOVERY_MIRROR');
  }
}

async function loadBoot(db: Database | undefined): Promise<Boot> {
  const endpoints = ['/jdc'];
  try {
    const urls = origins(
      (bindings.JINDAN_MIRRORS || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    );
    endpoints.push(...urls.slice(0, 7).map((url) => url + '/jdc'));
  } catch {
    console.warn('Invalid JINDAN_MIRRORS');
  }
  let directory = publicDirectory({}, 0);
  try {
    if (bindings.PUBLIC_DIRECTORY) directory = publicDirectory(JSON.parse(bindings.PUBLIC_DIRECTORY), 0);
  } catch {
    console.warn('Invalid PUBLIC_DIRECTORY');
  }
  if (db) {
    try {
      const previous = parsedByDb.get(db);
      const row = await db
        .prepare(
          'SELECT revision, ends_at, ' +
            'CASE WHEN revision = ? AND ends_at IS ? THEN NULL ELSE payload END AS payload ' +
            'FROM site_config WHERE starts_at<=unixepoch() ' +
            'AND (ends_at IS NULL OR ends_at>unixepoch()) ORDER BY revision DESC LIMIT 1',
        )
        .bind(previous?.revision ?? -1, previous?.endsAt ?? null)
        .first<Row>();
      if (row) {
        if (
          row.payload === null &&
          previous &&
          previous.revision === row.revision &&
          previous.endsAt === row.ends_at &&
          previous.site.expiresAt > Date.now()
        ) {
          // A warm isolate may reuse the projection for hours. The active row
          // was just checked, so mirrors can receive a fresh bounded lifetime.
          directory = {
            ...previous.site,
            expiresAt: Math.min(row.ends_at === null ? Infinity : row.ends_at * 1000, Date.now() + 86400000),
          };
        } else {
          const text =
            row.payload ??
            (
              await db
                .prepare('SELECT payload FROM site_config WHERE revision=?')
                .bind(row.revision)
                .first<{ payload: string }>()
            )?.payload;
          if (text) {
            directory = publicDirectory(
              JSON.parse(text),
              row.revision,
              row.ends_at ? row.ends_at * 1000 : undefined,
            );
            parsedByDb.set(db, {
              revision: row.revision,
              endsAt: row.ends_at,
              site: structuredClone(directory),
            });
          }
        }
      }
    } catch {
      /* The public site is still usable on a first boot or a D1 outage. */
    }
  }
  if (bindings.SEARCH_DISABLED === '1') directory.settings.search = false;
  return { directory, endpoints, mail: configured(bindings) };
}

export function getBoot(): Promise<Boot> {
  const scope = requestBoot.getStore();
  if (scope?.pending) return scope.pending;
  const db = bindings.DB;
  let pending: Promise<Boot>;
  if (!db) {
    pending = loadBoot(undefined);
  } else {
    const active = inflightByDb.get(db);
    if (active) {
      pending = active;
    } else {
      pending = loadBoot(db).finally(() => {
        inflightByDb.delete(db);
      });
      inflightByDb.set(db, pending);
    }
  }
  if (scope) scope.pending = pending;
  return pending;
}

// Only the public manifest and directory endpoints may tolerate a short
// delay. Server-side node grants, registration and search always use getBoot.
export async function publishedDirectory(url: URL) {
  const edge = edgeCache(url.origin, waitUntil);
  const key = 'directory/' + (bindings.SEARCH_DISABLED === '1' ? 'limited' : 'default');
  const hit = await edge?.get(key);
  if (hit) {
    try {
      const site: Site = await hit.json();
      if (site.expiresAt > Date.now()) return site;
    } catch {
      // Rebuild the public projection.
    }
  }
  const { directory } = await getBoot();
  if (directory.revision > 0) {
    edge?.put(key, JSON.stringify(directory), Math.min(30, (directory.expiresAt - Date.now()) / 1000));
  }
  return directory;
}
