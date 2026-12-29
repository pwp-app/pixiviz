import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isObject } from '../contracts';
import { Failure } from '../http';
import type { Credentials } from './token';

interface Account {
  slot: string;
  blocked: string;
  accessToken?: string;
  refreshToken?: string;
}
export interface Pool {
  source: string;
  client?: string;
  accounts: Account[];
  cursor: number;
  cooldowns: Map<string, number>;
}

// Keep parsed secrets and scheduling state scoped to the private bindings.
// Cold isolates consult the same cooldowns as the standalone SQLite adapter.
const pools = new WeakMap<Credentials, Pool>();
const invalid = () => new Failure(503, 'authorization_unavailable');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

// Preserve the single-account slot when migrating into a pool. Reordering or
// renaming an entry must never start a second rotation for the same credential.
export const refreshSlot = (env: Credentials, refresh: string) =>
  digest([env.PIXIV_CLIENT_ID, refresh].join(':'));

export function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,8192}$/.test(value);
}

function parsePool(env: Credentials, source: string): Account[] {
  if (source.length > 262144) throw invalid();
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 16) throw invalid();
  const ids = new Set<string>();
  const tokens = new Set<string>();
  const uniqueToken = (value: unknown) => {
    if (value === undefined) return;
    if (!validToken(value) || tokens.has(value)) throw invalid();
    tokens.add(value);
    return value;
  };
  return raw.map((row) => {
    if (!isObject(row) || Object.keys(row).some((k) => !['id', 'accessToken', 'refreshToken'].includes(k)))
      throw invalid();
    const id = row.id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) || ids.has(id))
      throw invalid();
    ids.add(id);
    const accessToken = uniqueToken(row.accessToken);
    const refreshToken = uniqueToken(row.refreshToken);
    if (!accessToken && !refreshToken) throw invalid();
    const slot = refreshToken ? refreshSlot(env, refreshToken) : digest('access/' + id + '/' + accessToken);
    return { slot, blocked: refreshToken ? 'blocked/' + slot : slot, accessToken, refreshToken };
  });
}

export function readPool(env: Credentials) {
  const source = env.PIXIV_TOKEN_POOL;
  if (!source) return;
  if (env.PIXIV_ACCESS_TOKEN || env.PIXIV_REFRESH_TOKEN) throw invalid();
  let pool = pools.get(env);
  if (!pool || pool.source !== source || pool.client !== env.PIXIV_CLIENT_ID) {
    pool = {
      source,
      client: env.PIXIV_CLIENT_ID,
      accounts: parsePool(env, source),
      cursor: 0,
      cooldowns: new Map(),
    };
    pools.set(env, pool);
  }
  if (
    pool.accounts.some((a) => a.refreshToken) &&
    (!env.DB ||
      !env.PIXIV_CLIENT_ID?.trim() ||
      !env.PIXIV_CLIENT_SECRET?.trim() ||
      !env.PIXIV_HASH_SECRET?.trim() ||
      Buffer.from(env.TOKEN_ENCRYPTION_KEY || '', 'base64').length !== 32)
  )
    throw invalid();
  return pool;
}

export function hasPixivAuth(env: Credentials) {
  return !!(readPool(env) || env.PIXIV_ACCESS_TOKEN || env.PIXIV_REFRESH_TOKEN);
}
