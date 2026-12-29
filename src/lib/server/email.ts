import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { Failure } from '#core/http.ts';
import { normalizeEmail, type Role, type EraseTarget } from '#lib/identity.ts';
import type { Database } from '#core/pixiv/token.ts';

export type Sender = {
  send(message: {
    from: { name: string; email: string };
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
};
export interface LoginEnv {
  AUTH_SECRET?: string;
  AUTH_SECRET_PREVIOUS?: string;
  EMAIL_FROM?: string;
  EMAIL?: Sender;
}

const now = () => Math.floor(Date.now() / 1000);
const invalid = () => new Failure(401, 'invalid_code');
const missing = () => new Failure(503, 'mail_unavailable');
const digest = (secret: Buffer, purpose: string) =>
  createHmac('sha256', secret)
    .update('pixiviz/v2/' + purpose)
    .digest();
function key(secret: string | undefined) {
  const bytes = Buffer.from(secret || '', 'base64');
  if (bytes.length !== 32) throw missing();
  return bytes;
}
export function configured(env: LoginEnv) {
  return !!(
    env.EMAIL &&
    normalizeEmail(env.EMAIL_FROM) &&
    Buffer.from(env.AUTH_SECRET || '', 'base64').length === 32
  );
}

async function limit(db: Database, secret: Buffer, id: string, max: number, window = 3600) {
  const timestamp = now();
  const end = timestamp - (timestamp % window) + window;
  const row = await db
    .prepare(
      'INSERT INTO auth_limits (bucket,attempts,expires) VALUES(?,1,?) ' +
        'ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts',
    )
    .bind(digest(secret, 'limit/' + id + '/' + end).toString('hex'), end)
    .first<{ attempts: number }>();
  if (!row || row.attempts > max) throw new Failure(429, 'rate_limited', end - timestamp);
}

type EraseProof = { target: EraseTarget; session: string; id: string };
const addressKey = (secret: Buffer, email: string, target?: EraseTarget) =>
  digest(secret, (target ? 'erase/' + target + '/' : 'email/') + email).toString('hex');
const codeKey = (challenge: string, email: string, code: string, scope?: EraseProof) =>
  'otp/' +
  (scope ? scope.target + '/' + scope.id + '/' + scope.session + '/' : '') +
  challenge +
  '/' +
  email +
  '/' +
  code;

export async function forgetCodes(db: Database, env: LoginEnv, email: string) {
  const secret = key(env.AUTH_SECRET);
  await db
    .prepare('DELETE FROM login_challenges WHERE address IN (?,?,?)')
    .bind(
      addressKey(secret, email),
      addressKey(secret, email, 'account'),
      addressKey(secret, email, 'library'),
    )
    .run();
}

// This receipt can only confirm that a previously synced, random account ID
// has disappeared. It grants no access to the account or to a new registration
// for the same email. We need no registry of previously deleted users.
export function receipt(env: LoginEnv, id: string) {
  return id + '.' + digest(key(env.AUTH_SECRET), 'presence/' + id).toString('hex');
}
export function receiptOwner(env: LoginEnv, token: string | null) {
  if (!token || !/^[0-9a-f-]{36}\.[0-9a-f]{64}$/.test(token)) return;
  const [id, mac] = token.split('.');
  for (const secret of [env.AUTH_SECRET, env.AUTH_SECRET_PREVIOUS]) {
    if (secret && timingSafeEqual(Buffer.from(mac, 'hex'), digest(key(secret), 'presence/' + id))) return id;
  }
}

export async function sendCode(db: Database, env: LoginEnv, email: string, ip: string, scope?: EraseProof) {
  const from = normalizeEmail(env.EMAIL_FROM);
  if (!configured(env) || !env.EMAIL) throw missing();
  const secret = key(env.AUTH_SECRET);
  await limit(db, secret, 'mail-ip/' + ip, 25);
  await limit(db, secret, 'mail-address/' + email, 6);
  const address = addressKey(secret, email, scope?.target);
  const challenge = crypto.randomUUID();
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const proof = digest(secret, codeKey(challenge, email, code, scope)).toString('hex');
  const time = now();
  await db.prepare('DELETE FROM login_challenges WHERE expires<=?').bind(time).run();
  await db.prepare('DELETE FROM auth_limits WHERE expires<=?').bind(time).run();
  const result = await db
    .prepare(
      'INSERT INTO login_challenges(address,nonce,proof,attempts,created,expires) VALUES (?,?,?,0,?,?) ' +
        'ON CONFLICT(address) DO UPDATE SET nonce=excluded.nonce,proof=excluded.proof,attempts=0,' +
        'created=excluded.created,expires=excluded.expires WHERE login_challenges.created<=?',
    )
    .bind(address, challenge, proof, time, time + 600, time - 60)
    .run();
  if (!result.meta.changes) throw new Failure(429, 'rate_limited', 60);
  try {
    const purpose = scope?.target === 'account' ? '注销账号' : scope ? '清空账号记录' : '登录';
    const warning = scope
      ? '确认后将永久删除' + (scope.target === 'account' ? '账号、收藏和浏览历史' : '收藏和浏览历史') + '。'
      : '';
    await env.EMAIL.send({
      from: { name: 'Pixiviz', email: from },
      to: email,
      subject: 'Pixiviz ' + purpose + '验证码',
      text:
        warning +
        '你的 Pixiviz ' +
        purpose +
        '验证码为 ' +
        code +
        '。10 分钟内有效，仅能使用一次。请勿向任何人透露验证码。若非本人操作，请忽略此邮件。',
      html:
        '<div lang="zh-CN" style="max-width:460px;margin:32px auto;color:#24242b;font:16px/1.7 sans-serif">' +
        '<strong style="font-size:23px">Pixiviz</strong><h1 style="font-size:20px">' +
        purpose +
        '</h1><p>' +
        warning +
        '</p>' +
        '<p style="letter-spacing:8px;font:bold 32px monospace;color:#bd3156">' +
        code +
        '</p>' +
        '<p>10 分钟内有效，仅能使用一次。请勿向任何人透露验证码。</p><p>若非本人操作，请忽略此邮件。</p></div>',
    });
  } catch {
    await db.prepare('DELETE FROM login_challenges WHERE nonce=?').bind(challenge).run();
    throw missing();
  }
  return { challenge, expiresIn: 600, resendIn: 60 };
}

// A successful guess is not enough. Only the request which atomically consumes
// the still-current challenge can create a session, including under concurrency.
export async function verifyCode(
  db: Database,
  env: LoginEnv,
  email: string,
  ip: string,
  input: Record<string, unknown>,
  scope?: EraseProof,
) {
  const code = input.code;
  const challenge = input.challenge;
  const secret = key(env.AUTH_SECRET);
  if (
    typeof challenge !== 'string' ||
    !/^[\da-f-]{36}$/.test(challenge) ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  )
    throw invalid();
  await limit(db, secret, 'check/' + ip, 50, 600);
  const address = addressKey(secret, email, scope?.target);
  const row = await db
    .prepare(
      'UPDATE login_challenges SET attempts=attempts+1 WHERE address=? AND nonce=? AND attempts<5 AND expires>? RETURNING proof',
    )
    .bind(address, challenge, now())
    .first<{ proof: string }>();
  const actual = digest(secret, codeKey(challenge, email, code, scope));
  if (!row || !timingSafeEqual(actual, Buffer.from(row.proof, 'hex'))) throw invalid();
  const result = await db
    .prepare(
      "UPDATE login_challenges SET nonce=?,proof='',attempts=5 WHERE address=? AND nonce=? AND expires>?",
    )
    .bind(crypto.randomUUID(), address, challenge, now())
    .run();
  if (!result.meta.changes) throw invalid();
}

type Account = { id: string; email: string; role: Role; wrapped_key: string };

function wrap(master: Buffer, id: string, data: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', digest(master, 'wrap'), iv);
  cipher.setAAD(Buffer.from(id));
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function unwrap(master: Buffer, account: Account) {
  const data = Buffer.from(account.wrapped_key, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', digest(master, 'wrap'), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(account.id));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
}

// Email-only sign-in permits recovery on a new device. D1 alone cannot open
// an encrypted library. The Worker with the wrapping secret can recover it.
export async function getAccount(db: Database, env: LoginEnv, email: string, registration: boolean) {
  const master = key(env.AUTH_SECRET);
  let created = false;
  if (registration) {
    const id = crypto.randomUUID();
    const inserted = await db
      .prepare(
        'INSERT INTO accounts(id,email,wrapped_key,created) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING',
      )
      .bind(id, email, wrap(master, id, randomBytes(32)), now())
      .run();
    created = inserted.meta.changes === 1;
  }
  const account = await db
    .prepare('SELECT id,email,role,wrapped_key FROM accounts WHERE email=?')
    .bind(email)
    .first<Account>();
  if (!account) throw new Failure(403, 'registration_closed');
  let value: Buffer;
  try {
    value = unwrap(master, account);
  } catch {
    if (!env.AUTH_SECRET_PREVIOUS) throw new Failure(503, 'vault_unavailable');
    value = unwrap(key(env.AUTH_SECRET_PREVIOUS), account);
    await db
      .prepare('UPDATE accounts SET wrapped_key=? WHERE id=? AND wrapped_key=?')
      .bind(wrap(master, account.id, value), account.id, account.wrapped_key)
      .run();
  }
  return {
    id: account.id,
    email: account.email,
    role: account.role,
    receipt: receipt(env, account.id),
    vaultKey: value.toString('base64'),
    created,
  };
}
