import { createHash, randomBytes } from 'node:crypto';
import { getAccount, sendCode, verifyCode, forgetCodes, receipt, receiptOwner, type LoginEnv } from './email';
import { manageAnnouncements } from './announcements';
import { isObject } from '#core/contracts.ts';
import { checkRate } from '#core/guard.ts';
import { Failure, limitedText, problem } from '#core/http.ts';
import type { Database } from '#core/pixiv/token.ts';
import { normalizeEmail, type Role } from '#lib/identity.ts';

export type AccountSettings = { registration: boolean; syncMaintenance: string };
type Person = { id: string; email: string; role: Role; revision: number; resetRevision: number };
type Vault = Person & { library: string | null };
export type AccountContext = {
  request: Request;
  action: string;
  ip: string;
  token?: string;
  cookie: (value: string, maxAge: number) => void;
};

const lifespan = 30 * 86400;
const timestamp = () => Math.floor(Date.now() / 1000);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const unauthenticated = () => new Failure(401, 'session_expired');

const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });

async function readBody(request: Request, size: number) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    throw new Failure(415, 'invalid_body');
  const body = await limitedText(request, size);
  try {
    const data: unknown = JSON.parse(body);
    if (isObject(data)) return data;
  } catch {
    /* reject rather than interpreting an invalid payload */
  }
  throw new Failure(400, 'invalid_body');
}

async function authenticate(ctx: AccountContext, db: Database, config: AccountSettings, env: LoginEnv) {
  const input = await readBody(ctx.request, 2048);
  const email = normalizeEmail(input.email);
  if (!email) throw new Failure(400, 'invalid_email');
  if (ctx.action === 'code') return json(await sendCode(db, env, email, ctx.ip));
  await verifyCode(db, env, email, ctx.ip, input);
  const account = await getAccount(db, env, email, config.registration);
  const now = timestamp();
  await db
    .prepare('DELETE FROM sessions WHERE expires<=? OR hash=?')
    .bind(now, digest(ctx.token || ''))
    .run();
  await db.prepare('DELETE FROM auth_limits WHERE expires<=?').bind(now).run();
  const token = randomBytes(32).toString('hex');
  const device = randomBytes(32).toString('hex');
  await db
    .prepare('INSERT INTO sessions(hash,account,expires,device_hash) VALUES(?,?,?,?)')
    .bind(digest(token), account.id, now + lifespan, digest(device))
    .run();
  ctx.cookie(token, lifespan);
  return json({ ...account, device });
}

export const cookieName = (url: URL) => (url.protocol === 'https:' ? '__Host-pixiviz' : 'pixiviz-dev');

export async function isAdmin(db: Database | undefined, token: string | undefined) {
  if (!db || !token || !/^[a-f0-9]{64}$/.test(token)) return false;
  const admin = await db
    .prepare("SELECT 1 FROM accounts JOIN sessions ON account=id WHERE hash=? AND expires>? AND role='admin'")
    .bind(digest(token), timestamp())
    .first();
  return !!admin;
}

async function readLibrary(ctx: AccountContext, db: Database, env: LoginEnv) {
  const user =
    ctx.token &&
    /^[a-f0-9]{64}$/.test(ctx.token) &&
    (await db
      .prepare(
        'SELECT id,email,role,revision,reset_revision AS resetRevision,library FROM accounts JOIN sessions ON account=id WHERE hash=? AND expires>?',
      )
      .bind(digest(ctx.token), timestamp())
      .first<Vault>());
  if (user) return json({ ...user, receipt: receipt(env, user.id), serverTime: Date.now() });
  // An expired cookie alone must not cause the loss of offline edits.
  const id = receiptOwner(env, ctx.request.headers.get('x-pixiviz-receipt'));
  if (id && !(await db.prepare('SELECT 1 FROM accounts WHERE id=?').bind(id).first()))
    throw new Failure(410, 'account_deleted');
  throw unauthenticated();
}

async function erase(
  db: Database,
  env: LoginEnv,
  ctx: AccountContext,
  user: Person,
  session: string,
  device: string,
  body: Record<string, unknown>,
) {
  if (body.target !== 'account' && body.target !== 'library') throw new Failure(400, 'invalid_body');
  const scope = { target: body.target, session, id: user.id } as const;
  if (ctx.action === 'erase-code') return json(await sendCode(db, env, user.email, ctx.ip, scope));
  if (user.revision !== body.revision) throw new Failure(409, 'revision_conflict');
  await verifyCode(db, env, user.email, ctx.ip, body, scope);
  const remove = body.target === 'account';
  if (remove) await forgetCodes(db, env, user.email);
  const sql = remove
    ? 'DELETE FROM accounts'
    : 'UPDATE accounts SET library=NULL,revision=revision+1,reset_revision=revision+1,updated=unixepoch()';
  const result = await db
    .prepare(
      sql +
        ' WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM sessions WHERE account=accounts.id AND hash=? AND device_hash=? AND expires>unixepoch()) RETURNING id',
    )
    .bind(user.id, user.revision, session, device)
    .first<{ id: string }>();
  // D1 can include cascading session removals in its affected-row count.
  if (result?.id !== user.id) throw new Failure(409, 'revision_conflict');
  if (remove) ctx.cookie('', 0);
  return json({ deleted: remove, revision: user.revision + 1 });
}

export async function accountApi(
  ctx: AccountContext,
  db: Database | undefined,
  config: AccountSettings,
  env: LoginEnv,
) {
  try {
    const { action, request, token } = ctx;
    const expectedOrigin = new URL(request.url).origin;
    const origin = request.headers.get('origin');
    const referer = request.headers.get('referer');
    const site = request.headers.get('sec-fetch-site')?.toLowerCase();
    if (
      request.headers.get('x-pixiviz') !== '1' ||
      (origin !== null && origin !== expectedOrigin) ||
      (request.method !== 'GET' && origin !== expectedOrigin) ||
      (referer !== null && URL.parse(referer)?.origin !== expectedOrigin) ||
      (site !== undefined && site !== 'same-origin')
    ) {
      throw new Failure(403, 'origin_denied');
    }
    checkRate('account-pre', ctx.ip, 150, 10_000);
    if (action === 'logout' && request.method === 'POST') {
      ctx.cookie('', 0);
      if (token && db) await db.prepare('DELETE FROM sessions WHERE hash=?').bind(digest(token)).run();
      return json({ ok: true });
    }
    if (!db || config.syncMaintenance) throw new Failure(503, 'sync_disabled');
    if ((action === 'code' || action === 'verify') && request.method === 'POST') {
      return await authenticate(ctx, db, config, env);
    }
    if (action === 'library' && request.method === 'GET') return await readLibrary(ctx, db, env);
    const libraryWrite = action === 'library' && request.method === 'PUT';
    if (
      !libraryWrite &&
      (request.method !== 'POST' || !['unlock', 'erase-code', 'erase', 'announcements'].includes(action))
    )
      throw new Failure(404, 'not_found');
    if (!token || !/^[a-f0-9]{64}$/.test(token)) throw unauthenticated();
    const body = await readBody(
      request,
      libraryWrite ? 1_800_000 : action === 'announcements' ? 16_384 : 2048,
    );
    if (typeof body.device !== 'string' || !/^[a-f0-9]{64}$/.test(body.device)) throw unauthenticated();
    const user = await db
      .prepare(
        'SELECT id,email,role,revision,reset_revision AS resetRevision FROM accounts JOIN sessions ON account=id WHERE hash=? AND expires>? AND device_hash=?',
      )
      .bind(digest(token), timestamp(), digest(body.device))
      .first<Person>();
    if (!user) throw unauthenticated();
    if (body.id !== user.id) throw new Failure(409, 'account_changed');
    if (action === 'announcements') {
      if (user.role !== 'admin') throw new Failure(403, 'admin_required');
      return json(await manageAnnouncements(db, [user.id, digest(token), digest(body.device)], body));
    }
    if (action === 'erase-code' || action === 'erase') {
      return await erase(db, env, ctx, user, digest(token), digest(body.device), body);
    }
    if (action === 'unlock') {
      const { id, vaultKey } = await getAccount(db, env, user.email, false);
      if (id !== user.id) throw unauthenticated();
      return json({ vaultKey });
    }
    if (user.resetRevision !== (body.resetRevision ?? 0)) throw new Failure(409, 'revision_conflict');
    const library = body.library;
    if (
      typeof library !== 'string' ||
      library.length < 40 ||
      library.length % 4 !== 0 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(library)
    )
      throw new Failure(400, 'invalid_library');
    if (user.revision !== body.revision) throw new Failure(409, 'revision_conflict');
    const result = await db
      .prepare(
        'UPDATE accounts SET library=?,revision=revision+1,updated=? WHERE id=? AND revision=? ' +
          'AND EXISTS(SELECT 1 FROM sessions WHERE hash=? AND account=accounts.id AND expires>? AND device_hash=?)',
      )
      .bind(library, timestamp(), user.id, user.revision, digest(token), timestamp(), digest(body.device))
      .run();
    if (result.meta.changes !== 1) throw new Failure(409, 'revision_conflict');
    return json({ revision: user.revision + 1 });
  } catch (error) {
    // Do not attach auth requests or database contents to diagnostics.
    return problem(error instanceof Failure ? error : new Failure(503, 'sync_unavailable'));
  }
}
