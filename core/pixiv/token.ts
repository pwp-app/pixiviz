import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { plain, positive, record } from '../contracts';
import { Failure, failure, type ReadOptions } from '../http';
import { getJson } from './upstream';

// Deliberately a tiny subset of D1, also implemented by the standalone SQLite adapter.
export interface Database {
  prepare(sql: string): {
    bind(...args: (number | string | null | Uint8Array<ArrayBuffer>)[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}

export interface Credentials extends ReadOptions {
  PIXIV_ACCESS_TOKEN?: string;
  PIXIV_REFRESH_TOKEN?: string;
  PIXIV_CLIENT_ID?: string;
  PIXIV_CLIENT_SECRET?: string;
  PIXIV_HASH_SECRET?: string;
  PIXIV_USER_AGENT?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  DB?: Database;
}

interface Token {
  access: string;
  refresh: string;
  expires: number;
}
interface Row {
  value: string | null;
  retry_at: number;
  lease_until: number;
}
const seconds = () => Math.floor(Date.now() / 1000);
const unavailable = () => new Failure(503, 'authorization_unavailable');
const expired = () => new Failure(503, 'authorization_expired');

export function appHeaders(env: Credentials) {
  return {
    'User-Agent': env.PIXIV_USER_AGENT || 'PixivIOSApp/7.13.3 (iOS 14.6; iPhone13,2)',
    'App-OS': 'ios',
    'App-OS-Version': '14.6',
    'Accept-Language': 'zh-CN',
  };
}

function seal(value: Token, key: Buffer, slot: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(slot));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

function open(value: string, key: Buffer, slot: string): Token {
  try {
    const data = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(slot));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  } catch {
    throw unavailable();
  }
}

async function refreshToken(env: Credentials, refresh: string): Promise<Token> {
  if (!env.PIXIV_CLIENT_ID || !env.PIXIV_CLIENT_SECRET || !env.PIXIV_HASH_SECRET) throw unavailable();
  const time = new Date().toISOString().replace(/\.\d+Z$/, '+00:00');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: env.PIXIV_CLIENT_ID,
    client_secret: env.PIXIV_CLIENT_SECRET,
    refresh_token: refresh,
    get_secure_url: '1',
    include_policy: 'true',
  });
  const result = await getJson(
    env,
    new URL('https://oauth.secure.pixiv.net/auth/token'),
    {
      method: 'POST',
      body,
      headers: {
        ...appHeaders(env),
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Client-Time': time,
        // Required for interoperability with the upstream client protocol.
        'X-Client-Hash': createHash('md5')
          .update(time + env.PIXIV_HASH_SECRET)
          .digest('hex'),
      },
    },
    true,
  );
  const data = record(result.response ?? result);
  const access = plain(data.access_token, 8192);
  const ttl = positive(data.expires_in);
  if (!access || ttl < 30) throw expired();
  return {
    access,
    refresh: plain(data.refresh_token, 8192) || refresh,
    expires: seconds() + Math.min(ttl, 86400),
  };
}

// One lease shared across Workers and requests. The old refresh token is
// retained until a complete, validated rotation commits under the same lease.
export async function accessToken(env: Credentials, rejected?: string): Promise<string> {
  const initial = env.PIXIV_REFRESH_TOKEN;
  if (!initial) {
    if (!env.PIXIV_ACCESS_TOKEN) throw unavailable();
    if (env.PIXIV_ACCESS_TOKEN === rejected) throw expired();
    return env.PIXIV_ACCESS_TOKEN;
  }
  const db = env.DB;
  const key = Buffer.from(env.TOKEN_ENCRYPTION_KEY || '', 'base64');
  if (!db || key.length !== 32) throw unavailable();
  const slot = createHash('sha256').update([env.PIXIV_CLIENT_ID, initial].join(':')).digest('hex');
  const owner = crypto.randomUUID();
  const read = () =>
    db.prepare('SELECT value,retry_at,lease_until FROM pixiv_tokens WHERE id=?').bind(slot).first<Row>();
  for (let attempt = 0; attempt < 24; attempt++) {
    const row = await read();
    const previous = row?.value ? open(row.value, key, slot) : undefined;
    const valid = previous && previous.access !== rejected && previous.expires > seconds();
    if (previous && valid && previous.expires - seconds() > 90) return previous.access;
    if (row && row.retry_at > seconds()) {
      if (previous && valid) return previous.access;
      throw new Failure(503, 'authorization_cooldown', row.retry_at - seconds());
    }
    if (!row || row.lease_until <= seconds()) {
      const acquired = await db
        .prepare(
          'INSERT INTO pixiv_tokens (id,owner,lease_until) VALUES (?,?,?) ' +
            'ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,lease_until=excluded.lease_until ' +
            'WHERE lease_until<=? AND retry_at<=? AND value IS ?',
        )
        .bind(slot, owner, seconds() + 16, seconds(), seconds(), row?.value ?? null)
        .run();
      if (acquired.meta.changes === 1) {
        try {
          const next = await refreshToken(env, previous?.refresh || initial);
          const saved = await db
            .prepare(
              'UPDATE pixiv_tokens SET value=?,lease_until=0,retry_at=0,owner=NULL WHERE id=? AND owner=?',
            )
            .bind(seal(next, key, slot), slot, owner)
            .run();
          if (saved.meta.changes !== 1) throw unavailable();
          return next.access;
        } catch (cause) {
          const error = failure(cause);
          const cooldown = error.retry || (error.code === 'authorization_expired' ? 900 : 60);
          await db
            .prepare('UPDATE pixiv_tokens SET lease_until=0,owner=NULL,retry_at=? WHERE id=? AND owner=?')
            .bind(seconds() + cooldown, slot, owner)
            .run();
          if (previous && valid && previous.expires > seconds()) return previous.access;
          throw error;
        }
      }
    }
    if (previous && valid) return previous.access;
    await new Promise((resolve) => setTimeout(resolve, Math.min(100 + attempt * 50, 500)));
  }
  throw unavailable();
}
