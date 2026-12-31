import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { publicAnnouncements } from '../src/lib/server/announcements';
import { accountApi, isAdmin } from '../src/lib/server/account';
import { getAccount, configured, type LoginEnv } from '../src/lib/server/email';
import { normalizeEmail } from '../src/lib/identity';
import { decrypt, encrypt, encryptedLength, unsealKey } from '../src/lib/client/crypto';
import { Storage } from '../src/lib/client/vault';
import { collected, emptyLibrary, snapshot } from '../src/lib/library';
import { art, database, local } from './fixtures';

function setup(t: TestContext) {
  const { DB, sqlite } = database(t);
  const messages = new Map<string, string>();
  const env: LoginEnv = {
    EMAIL_FROM: 'gallery@example.org',
    AUTH_SECRET: randomBytes(32).toString('base64'),
    EMAIL: {
      async send({ from, to, text, html }) {
        assert.equal(from.email, 'gallery@example.org');
        const code = text.match(/\b[0-9]{6}\b/)?.[0] || '';
        assert.ok(code && html.includes(code));
        messages.set(to, code);
      },
    },
  };
  const config = { registration: true, syncMaintenance: '' };
  let cookie = '';
  async function call(
    action: string,
    payload?: object,
    origin = 'https://gallery.test',
    token = cookie,
    receipt = '',
  ) {
    const method = action === 'library' ? (payload ? 'PUT' : 'GET') : 'POST';
    const res = await accountApi(
      {
        action,
        ip: '192.0.2.1',
        token,
        cookie(value) {
          cookie = value;
        },
        request: local('/account/' + action, {
          method,
          headers: {
            'X-Pixiviz': '1',
            'X-Pixiviz-Receipt': receipt,
            Origin: origin,
            'content-type': 'application/json',
          },
          body: payload ? JSON.stringify(payload) : undefined,
        }),
      },
      DB,
      config,
      env,
    );
    assert.match(res.headers.get('cache-control')!, /no-store/);
    return res;
  }
  async function code(email: string) {
    const res = await call('code', { email });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ['challenge', 'expiresIn', 'resendIn']);
    assert.equal(body.expiresIn, 600);
    assert.equal(body.resendIn, 60);
    return { email, challenge: body.challenge, code: messages.get(email)! };
  }
  return { DB, sqlite, env, config, call, code, messages, session: () => cookie };
}

test('email validation, anti-CSRF, maintenance, mail delivery failure and registration gate', async (t) => {
  assert.equal(normalizeEmail('  Pix+two@Example.ORG '), 'pix+two@example.org');
  for (const value of [
    'a',
    'a..b@example.org',
    'a@b',
    'x@.com',
    'x@host.com\r\nCc:injection@example.com',
    null,
  ]) {
    assert.equal(normalizeEmail(value), '');
  }
  const { call, config, env, code, messages } = setup(t);
  const email = 'test@example.org';
  assert.equal((await call('code', { email }, 'https://reader.test')).status, 403);
  assert.equal(messages.size, 0);
  config.syncMaintenance = 'scheduled';
  assert.equal((await call('code', { email })).status, 503);
  config.syncMaintenance = '';
  config.registration = false;
  const proof = await code(email);
  assert.equal((await call('verify', proof)).status, 403);
  assert.equal((await call('library')).status, 401);
  env.EMAIL = {
    async send() {
      throw Error('mock upstream information');
    },
  };
  const failed = await call('code', { email: 'another@example.org' });
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /mock upstream/);
  env.EMAIL = undefined;
  assert.equal(configured(env), false);
});

test('codes have bounded attempts, a resend cooldown, single use and expiry', async (t) => {
  const { call, code, sqlite } = setup(t);
  const email = 'first@example.org';
  const proof = await code(email);
  assert.equal((await call('code', { email })).status, 429);
  const raw = sqlite.prepare('SELECT * FROM login_challenges').get();
  assert.equal(raw?.proof?.toString().length, 64);
  assert.ok(!JSON.stringify(raw).includes(email));
  for (let n = 0; n < 5; n++) {
    const wrong = { ...proof, code: proof.code === '123456' ? '000000' : '123456' };
    assert.equal((await call('verify', wrong)).status, 401);
  }
  assert.equal((await call('verify', proof)).status, 401);
  const expired = await code('second@example.org');
  sqlite.exec('UPDATE login_challenges SET expires=0');
  assert.equal((await call('verify', expired)).status, 401);
  const valid = await code('third@example.org');
  const replies = await Promise.all([call('verify', valid), call('verify', valid)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 401]);
  assert.equal((await call('verify', valid)).status, 401);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 1);
});

test('new device login recovers a per-user key, CAS prevents lost writes, logout revokes the session', async (t) => {
  const { DB, sqlite, env, session, call, code } = setup(t);
  const email = 'sync@example.org';
  const proof = await code(email);
  const response = await call('verify', proof);
  const { id, vaultKey, device, created, receipt } = await response.json();
  assert.equal(created, true);
  assert.equal((await getAccount(DB, env, email, true)).created, false);
  assert.equal((await getAccount(DB, env, email, false)).created, false);
  assert.equal(response.status, 200);
  const token = session();
  const key = await unsealKey(vaultKey);
  assert.equal(key.extractable, false);
  const library = emptyLibrary();
  library.history.push(snapshot(art(8601)));
  const encrypted = await encrypt(key, id, 1, library);
  assert.equal(encryptedLength(library), encrypted.length);
  const before = await call('library');
  const { serverTime, ...initial } = await before.json();
  assert.ok(Number.isSafeInteger(serverTime) && Math.abs(serverTime - Date.now()) < 5000);
  assert.deepEqual(initial, {
    id,
    email,
    role: 'user',
    library: null,
    revision: 0,
    resetRevision: 0,
    receipt,
  });
  assert.equal((await call('unlock', { id })).status, 401);
  assert.equal((await call('unlock', { id, device: '0'.repeat(64) })).status, 401);
  assert.equal((await call('unlock', { id, device }, undefined, '0'.repeat(64))).status, 401);
  assert.ok((await (await call('unlock', { id, device })).json()).vaultKey === vaultKey);
  assert.notEqual(sqlite.prepare('SELECT device_hash FROM sessions').get()?.device_hash, device);
  assert.equal((await call('library', { id, revision: 0, library: encrypted })).status, 401);
  assert.equal((await call('library', { id: 'other', device, revision: 0, library: encrypted })).status, 409);
  const put = () => call('library', { id, device, revision: 0, library: encrypted });
  assert.deepEqual((await Promise.all([put(), put()])).map((r) => r.status).sort(), [200, 409]);
  const stored = sqlite.prepare('SELECT wrapped_key,library FROM accounts').get()!;
  assert.ok(!JSON.stringify(stored).includes(vaultKey));
  assert.ok(!JSON.stringify(stored).includes('湖上'));
  assert.notEqual(sqlite.prepare('SELECT hash FROM sessions').get()?.hash, token);
  const nextSecret = randomBytes(32).toString('base64');
  await assert.rejects(
    getAccount(DB, { ...env, AUTH_SECRET: nextSecret }, email, false),
    /vault_unavailable/,
  );
  const recovered = await getAccount(
    DB,
    { ...env, AUTH_SECRET: nextSecret, AUTH_SECRET_PREVIOUS: env.AUTH_SECRET },
    email,
    false,
  );
  assert.ok(recovered.vaultKey === vaultKey);
  assert.ok((await getAccount(DB, { ...env, AUTH_SECRET: nextSecret }, email, false)).vaultKey === vaultKey);
  assert.notEqual(sqlite.prepare('SELECT wrapped_key FROM accounts').get()?.wrapped_key, stored.wrapped_key);
  const newDevice = await unsealKey(recovered.vaultKey);
  const fresh = await (await call('library')).json();
  assert.deepEqual(await decrypt(newDevice, id, fresh.revision, fresh.library), library);
  await assert.rejects(decrypt(newDevice, id, 2, fresh.library));
  await assert.rejects(decrypt(newDevice, 'other', 1, fresh.library));
  assert.equal((await call('logout')).status, 200);
  assert.equal(session(), '');
  assert.equal((await call('library', undefined, undefined, token)).status, 401);
});

test('two vaults rebase encrypted edits and only acknowledge the batch actually accepted', async (t) => {
  const { call, sqlite, code, session } = setup(t);
  const email = 'race@example.org';
  const sessions = new Map<string, string>();
  async function connect() {
    sqlite.exec('UPDATE login_challenges SET created=0');
    const { id, device, receipt } = await (await call('verify', await code(email), undefined, '')).json();
    sessions.set(device, session());
    const store = new Storage();
    await store.update((state) => {
      state.account = { id, device, email, receipt };
    });
    return { store, id, device };
  }
  const { store: a, id, device: first } = await connect();
  const { store: b } = await connect();
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const action = path.split('/').at(-1)!;
    const fromA = init.method === 'PUT' && body.device === first;
    if (fromA && ++puts === 1) await b.exchange(id);
    const response = await call(action, body, undefined, sessions.get(body?.device));
    if (fromA && puts === 2) {
      assert.equal(response.status, 200);
      // Added after the second upload began, before its response arrives.
      await a.change(id, { kind: 'forget', id: 1 });
      await a.change(id, { kind: 'save', item: snapshot(art(5)), folder: '旅行' });
    }
    return response;
  });
  await a.change(id, { kind: 'view', item: snapshot(art(1)) });
  await a.change(id, { kind: 'save', item: snapshot(art(2)), folder: 'default' });
  await b.change(id, { kind: 'view', item: snapshot(art(3)) });
  await b.change(id, { kind: 'save', item: snapshot(art(4)), folder: 'default' });
  const { vault } = await a.exchange(id);
  assert.equal(puts, 2);
  assert.equal(vault.revision, 2);
  assert.deepEqual(
    vault.pending.map((op) => op.change.kind),
    ['forget', 'save'],
  );
  assert.deepEqual(
    vault.synced.history.map((item) => item.id),
    [3],
  );
  assert.deepEqual(
    collected(vault.synced)
      .map((item) => item.id)
      .sort(),
    [2, 4, 5],
  );
  const sent = await a.exchange(id);
  const read = await b.exchange(id);
  assert.equal(sent.vault.pending.length, 0);
  assert.equal(read.vault.revision, 3);
  assert.deepEqual(read.vault.synced, sent.vault.synced);
  assert.deepEqual(read.vault.synced, vault.synced);
});

test('clearing records and account deletion require independent proofs bound to the current device', async (t) => {
  const { call, sqlite, session, code, messages } = setup(t);
  const email = 'wipe@example.org';
  const login = await code(email);
  const first = await (await call('verify', login)).json();
  const old = session();
  const library = 'a'.repeat(44);
  const oldWrite = { id: first.id, device: first.device, revision: 0, library };
  assert.equal((await call('library', oldWrite)).status, 200);
  sqlite.exec('UPDATE login_challenges SET created=0');
  // Make a second authenticated session without closing the first.
  const next = await (await call('verify', await code(email), undefined, '')).json();
  const token = session();
  const owner = { id: next.id, device: next.device, revision: 1 };
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 2);
  assert.equal((await call('erase-code', { ...owner, device: first.device, target: 'account' })).status, 401);
  assert.equal((await call('erase-code', { ...owner, id: 'other', target: 'account' })).status, 409);
  assert.equal((await call('erase-code', { ...owner, target: 'role' })).status, 400);
  assert.equal((await call('erase', { ...owner, ...login, target: 'account' })).status, 401);
  const send = async (target: string) => {
    const res = await call('erase-code', { ...owner, target, email: 'other@example.org' });
    assert.equal(res.status, 200);
    const { challenge } = await res.json();
    assert.equal(messages.size, 1);
    return { ...owner, target, challenge, code: messages.get(email) };
  };
  const clear = await send('library');
  assert.equal((await call('verify', { email, code: clear.code, challenge: clear.challenge })).status, 401);
  assert.equal((await call('erase', { ...clear, target: 'account' })).status, 401);
  assert.equal((await call('erase', { ...clear, device: first.device }, undefined, old)).status, 401);
  assert.equal((await call('erase', clear, 'https://other.test')).status, 403);
  assert.equal((await call('erase', clear)).status, 200);
  assert.equal((await call('erase', clear)).status, 409);
  const wiped = await (await call('library', undefined, undefined, old)).json();
  assert.equal(wiped.revision, 2);
  assert.equal(wiped.resetRevision, 2);
  assert.equal(wiped.library, null);
  assert.equal(wiped.email, email);
  // A client unaware of the reset cannot write back a stale library even if
  // it fetched the latest revision number first.
  assert.equal((await call('library', { ...oldWrite, revision: 2 }, undefined, old)).status, 409);
  assert.equal(
    (await call('library', { ...oldWrite, revision: 2, resetRevision: 2 }, undefined, old)).status,
    200,
  );
  const close = await send('account');
  assert.equal((await call('erase', close)).status, 409);
  assert.equal((await call('library', undefined, undefined, '', first.receipt)).status, 401);
  const result = await call('erase', { ...close, revision: 3 });
  assert.equal(result.status, 200);
  assert.equal(session(), '');
  for (const table of ['accounts', 'sessions', 'login_challenges'])
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM ' + table).get()?.n, 0);
  assert.equal((await call('library', undefined, undefined, old)).status, 401);
  assert.equal((await call('library', undefined, undefined, token, first.receipt)).status, 410);
  assert.equal(
    (await call('library', undefined, undefined, old, first.receipt.slice(0, -1) + '!')).status,
    401,
  );
  assert.equal((await call('erase', { ...close, revision: 3 }, undefined, token)).status, 401);
  const fresh = await (await call('verify', await code(email))).json();
  assert.notEqual(fresh.id, next.id);
  assert.notEqual(fresh.vaultKey, next.vaultKey);
  assert.equal(fresh.role, 'user');
  assert.equal((await (await call('library')).json()).library, null);
});

test('admin role is assigned only in D1, revoked live and checked on every bulletin write', async (t) => {
  const { DB, sqlite, session, call, code } = setup(t);
  const email = 'editor@example.org';
  const { id, device, role } = await (await call('verify', { ...(await code(email)), role: 'admin' })).json();
  assert.equal(role, 'user');
  const manage = (op: string, post?: unknown) =>
    call('announcements', { id, device, role: 'admin', op, post });
  const feed = (etag = '') =>
    publicAnnouncements(DB, local('/announcements', { headers: { 'If-None-Match': etag } }));
  const read = async () => (await (await feed()).json()).announcements;
  assert.equal(await isAdmin(DB, session()), false);
  assert.equal((await manage('list')).status, 403);
  const sql = sqlite.prepare('UPDATE accounts SET role=? WHERE id=?');
  assert.throws(() => sql.run('owner', id));
  sql.run('admin', id);
  assert.equal(await isAdmin(DB, session()), true);
  assert.equal((await (await call('library')).json()).role, 'admin');
  assert.equal((await call('announcements', { id, op: 'list' })).status, 401);
  assert.deepEqual((await (await manage('list')).json()).posts, []);
  const item = {
    title: '  升级通知  ',
    content: '本周将更新\n请提前备份。',
    footer: '维护组',
    expires: 0,
    published: false,
  };
  for (const patch of [
    { title: ' ' },
    { title: 'x'.repeat(101) },
    { footer: 1 },
    { content: 'x'.repeat(1201) },
    { published: 1 },
    { published: true, expires: Date.now() - 1 },
  ]) {
    assert.equal((await manage('create', { ...item, ...patch })).status, 400);
  }
  const create = await manage('create', item);
  assert.equal(create.status, 200);
  const [draft] = (await create.json()).posts;
  assert.equal(draft.title, '升级通知');
  assert.deepEqual(await read(), []);
  const post = { ...draft, published: true };
  const [published] = (await (await manage('update', post)).json()).posts;
  const live = await read();
  assert.deepEqual(live, [
    {
      title: published.title,
      content: item.content,
      footer: item.footer,
      expires: 0,
      id: 'post:' + draft.id + ':2',
    },
  ]);
  const tag = (await feed()).headers.get('etag')!;
  assert.equal((await feed(tag)).status, 304);
  assert.equal((await manage('update', post)).status, 409);
  assert.equal((await manage('remove', draft)).status, 409);
  const [changed] = (
    await (await manage('update', { ...published, title: '修订', expires: Date.now() + 30000 })).json()
  ).posts;
  assert.notEqual((await read())[0].id, live[0].id);
  assert.equal((await feed(tag)).status, 200);
  sqlite.exec('UPDATE announcements SET expires=1');
  assert.deepEqual(await read(), []);
  sql.run('user', id);
  assert.equal((await manage('remove', changed)).status, 403);
  assert.equal((await manage('list')).status, 403);
  assert.equal(await isAdmin(DB, session()), false);
  sql.run('admin', id);
  assert.equal((await manage('remove', changed)).status, 200);
  assert.deepEqual((await (await manage('list')).json()).posts, []);
});
