import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { Failure } from '../http';
import type { Database } from './token';

export interface Archive {
  get(key: string): Promise<{ text(): Promise<string>; raw?: Uint8Array } | null>;
  put(key: string, value: string, options?: { httpMetadata: { contentType: string } }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

export interface StorageEnv {
  DB?: Database;
  ARCHIVE?: Archive;
  API_STORAGE?: string;
  API_SNAPSHOT_DAILY_LIMIT?: string;
}

// Compact rows cover detail/profile pages. Gallery pages and large multi-page
// artworks have independent pools, so one popular search can't evict a whole
// artist's details. Bound binary payloads to 224 MiB before SQLite overhead.
const pools = [
  { base: 0, count: 8192, bytes: 8192 },
  { base: 8192, count: 4096, bytes: 32768 },
  { base: 12288, count: 64, bytes: 524288 },
];
const maxBytes = 8 * 1024 * 1024;
const hashOf = (key: string) => Number.parseInt(key.slice(-13, -5), 16);
function locations(key: string) {
  const hash = hashOf(key);
  return pools.map(({ base, count }) => base + (hash % count));
}

export function snapshots(db: Database): Archive {
  return {
    async get(key) {
      const row = await db
        .prepare('SELECT body FROM api_snapshots WHERE slot IN (?,?,?) AND digest=? LIMIT 1')
        .bind(...locations(key), key)
        .first<{ body: ArrayBuffer | number[] | Uint8Array }>();
      if (!row) return null;
      const bytes = new Uint8Array(row.body);
      return {
        raw: bytes,
        text: async () => inflateRawSync(bytes, { maxOutputLength: maxBytes }).toString('utf8'),
      };
    },
    async put(key, text) {
      if (Buffer.byteLength(text) > maxBytes) throw new Error('snapshot_too_large');
      const bytes = deflateRawSync(text, { level: 3 });
      const index = pools.findIndex((pool) => pool.bytes >= bytes.length);
      if (index === -1) throw new Error('snapshot_too_large');
      const slots = locations(key);
      // A BEFORE INSERT trigger evicts the old size class atomically.
      await db
        .prepare(
          'INSERT INTO api_snapshots(slot,hash,digest,body) VALUES (?,?,?,?) ' +
            'ON CONFLICT(slot) DO UPDATE SET hash=excluded.hash,digest=excluded.digest,body=excluded.body',
        )
        .bind(slots[index], hashOf(key), key, new Uint8Array(bytes))
        .run();
    },
    async delete(key) {
      await db
        .prepare('DELETE FROM api_snapshots WHERE slot IN (?,?,?) AND digest=?')
        .bind(...locations(key), key)
        .run();
    },
  };
}

export function storage(env: StorageEnv) {
  switch (env.API_STORAGE || (env.DB ? 'd1' : env.ARCHIVE ? 'r2' : 'off')) {
    case 'off':
      return;
    case 'd1':
      if (env.DB) return snapshots(env.DB);
      break;
    case 'r2':
      if (env.ARCHIVE) return env.ARCHIVE;
      break;
  }
  throw new Failure(503, 'invalid_storage');
}

export const dailySnapshots = { d1: 100000, r2: 25000 };

// Only count optional cache fills. Withdrawals, login, sync and mandatory
// checks never compete for this budget. SQLite nodes have no D1/R2 bill.
export async function reserveSnapshot(env: StorageEnv) {
  const setting = env.API_SNAPSHOT_DAILY_LIMIT;
  if (setting === undefined) return true;
  const r2 = env.API_STORAGE === 'r2';
  const limit =
    setting === 'auto'
      ? r2
        ? dailySnapshots.r2
        : dailySnapshots.d1
      : /^\d+$/.test(setting)
        ? Number(setting)
        : 0;
  if (!Number.isSafeInteger(limit) || limit <= 0 || !env.DB) return false;
  // Reserve atomically before the write, including failed attempts. A late
  // request from yesterday can never reset a newer day's budget.
  const row = await env.DB.prepare(
    'INSERT INTO api_cache_budget(kind,day,used) VALUES (?,unixepoch()/86400,1) ' +
      'ON CONFLICT(kind) DO UPDATE SET day=excluded.day,used=CASE WHEN day<excluded.day THEN 1 ELSE used+1 END ' +
      'WHERE day<excluded.day OR (day=excluded.day AND used<?) RETURNING used',
  )
    .bind(r2 ? 2 : 1, limit)
    .first();
  return !!row;
}
