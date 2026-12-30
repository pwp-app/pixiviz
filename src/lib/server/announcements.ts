import type { EdgeCache } from '#core/edge.ts';
import { createHash } from 'node:crypto';
import { isObject } from '#core/contracts.ts';
import { Failure, problem } from '#core/http.ts';
import type { Database } from '#core/pixiv/token.ts';
import type { Announcement, Notice } from '#lib/directory.ts';

const invalid = () => new Failure(400, 'invalid_announcement');
const exists =
  "EXISTS (SELECT 1 FROM accounts a JOIN sessions s ON s.account=a.id WHERE a.role='admin' " +
  'AND a.id=? AND s.hash=? AND s.device_hash=? AND s.expires>unixepoch())';

function field(value: unknown, limit: number, optional = false) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    (!optional && !value.trim()) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    throw invalid();
  return value.trim();
}

// Authorization is also checked by the write statement so that concurrent
// revocation of a role or device cannot leave a writable admin session.
export async function manageAnnouncements(
  db: Database,
  credentials: [string, string, string],
  body: Record<string, unknown>,
) {
  const { op, post } = body;
  if (op !== 'list') {
    if (!isObject(post)) throw invalid();
    const id = post.id;
    const revision = post.revision;
    if (
      op !== 'create' &&
      (typeof id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        Number(revision) < 1)
    )
      throw invalid();
    let result;
    if (op === 'remove') {
      result = await db
        .prepare('DELETE FROM announcements WHERE id=? AND revision=? AND ' + exists)
        .bind(String(id), Number(revision), ...credentials)
        .run();
    } else {
      const { published, expires } = post;
      const now = Date.now();
      if (
        typeof published !== 'boolean' ||
        typeof expires !== 'number' ||
        !Number.isSafeInteger(expires) ||
        expires < 0 ||
        expires > 8640000000000000 ||
        (published && expires && expires <= now)
      )
        throw invalid();
      const values = [
        field(post.title, 100),
        field(post.content, 1200),
        field(post.footer, 120, true),
        Number(published),
        expires,
        now,
      ];
      if (op === 'create') {
        result = await db
          .prepare(
            'INSERT INTO announcements(id,title,content,footer,published,expires,updated) ' +
              'SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM announcements)<50 AND ' +
              exists,
          )
          .bind(crypto.randomUUID(), ...values, ...credentials)
          .run();
      } else if (op === 'update') {
        result = await db
          .prepare(
            'UPDATE announcements SET title=?,content=?,footer=?,published=?,expires=?,updated=?,revision=revision+1 ' +
              'WHERE id=? AND revision=? AND ' +
              exists,
          )
          .bind(...values, String(id), Number(revision), ...credentials)
          .run();
      } else throw invalid();
    }
    if (result.meta.changes !== 1)
      throw new Failure(409, op === 'create' ? 'announcement_limit' : 'announcement_conflict');
  }
  const { results } = await db
    .prepare(
      'SELECT id,title,content,footer,published,expires,updated,revision FROM announcements WHERE ' +
        exists +
        ' ORDER BY updated DESC,id LIMIT 50',
    )
    .bind(...credentials)
    .all<Omit<Announcement, 'published'> & { published: number }>();
  return { posts: results.map((row) => ({ ...row, published: row.published === 1 })) };
}

// This public feed is deliberately independent from the monotonic Jindan
// directory. Changes here never publish a site revision or invalidate mirrors.
export async function publicAnnouncements(db: Database | undefined, request: Request, edge?: EdgeCache) {
  try {
    const hit = await edge?.get('announcements');
    const cached = hit && (await hit.text().catch(() => undefined));
    const live =
      !cached && db
        ? (
            await db
              .prepare(
                "SELECT 'post:' || id || ':' || revision AS id,title,content,footer,expires FROM announcements " +
                  'WHERE published=1 AND (expires=0 OR expires>?) ORDER BY updated DESC,id LIMIT 10',
              )
              .bind(Date.now())
              .all<Notice>()
          ).results
        : [];
    const data = cached || JSON.stringify({ announcements: live });
    if (!cached && db) {
      const expires = Math.min(...live.map((n) => n.expires || Infinity));
      edge?.put('announcements', data, Math.min(15, (expires - Date.now()) / 1000));
    }
    const etag = '"' + createHash('sha256').update(data).digest('hex') + '"';
    const headers = {
      etag,
      'cache-control': 'public, max-age=0, must-revalidate',
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
    };
    return request.headers.get('if-none-match') === etag
      ? new Response(null, { status: 304, headers })
      : new Response(data, { headers });
  } catch {
    return problem(new Failure(503, 'notices_unavailable'));
  }
}
