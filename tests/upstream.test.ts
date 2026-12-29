import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { api } from '../core/pixiv/api';
import { appUrl } from '../core/pixiv/app';
import { accessToken, hasPixivAuth, type Credentials } from '../core/pixiv/token';
import { parseQuery } from '../core/pixiv/query';
import { fetchWeb } from '../core/pixiv/web';
import { art, database, local, mock } from './fixtures';

const query = (path: string) => parseQuery(new URL('https://gallery.test/v1/' + path));
const credentials = {
  PIXIV_MODE: 'app',
  PIXIV_CLIENT_ID: 'test-client',
  PIXIV_CLIENT_SECRET: 'test-secret',
  PIXIV_HASH_SECRET: 'mock-hash',
  PIXIV_REFRESH_TOKEN: 'mock-initial',
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
};

test('strict route grammar, offsets and compatibility names', async () => {
  for (const path of [
    'illust/rank?mode=day_r18',
    'illust/rank?date=2025-02-29',
    'illust/related?id=0',
    'user/detail?id=1&id=2',
    'illust/search?word=..',
    'illust/search?keyword=x',
    'illust/rank?mode=constructor',
    'illust/detail?id=1&url=https://example.com',
    'illust/related?id=1&page=2&local=1',
    'illust/search?word=a&page=101',
  ]) {
    assert.throws(() => query(path), /invalid_parameters/);
  }
  assert.throws(() => query('public'), /not_found/);
  for (const [input, output, offset] of [
    ['illust/rank?mode=week&page=2', '/v1/illust/ranking', '30'],
    ['illust/detail?id=3', '/v1/illust/detail', null],
    ['illust/related?id=4&page=3', '/v2/illust/related', '60'],
    ['illust/search?word=blue&target=exact', '/v1/search/illust', '0'],
    ['user/search?keyword=artist&page=2', '/v1/search/user', '10'],
    ['user/detail?id=123', '/v1/user/detail', null],
    ['user/illusts?id=456', '/v1/user/illusts', '0'],
    ['ugoira/meta?id=7', '/v1/ugoira/metadata', null],
  ] as const) {
    const url = appUrl(query(input));
    assert.equal(url.origin, 'https://app-api.pixiv.net');
    assert.equal(url.pathname, output);
    assert.equal(url.searchParams.get('offset'), offset);
  }
  assert.equal(
    appUrl(query('illust/search?word=tree&target=exact')).searchParams.get('search_target'),
    'exact_match_for_tags',
  );
  const result = await api(local('/v1/ping'));
  assert.deepEqual(await result.json(), { pong: 1 });
  assert.equal((await api(local('/v1/user/search?keyword=alice'))).status, 503);
  assert.equal((await api(local('/v1/illust/search?word=lake'), { SEARCH_DISABLED: '1' })).status, 503);
});

test('concurrent refresh shares the lease, rotates encrypted credentials and retries rejected access once', async (t) => {
  const { DB, sqlite } = database(t);
  let refreshes = 0,
    reads = 0;
  const sent: string[] = [];
  const env: Credentials = {
    DB,
    ...credentials,
    request: mock(async (url, init) => {
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      if (url.hostname === 'oauth.secure.pixiv.net') {
        assert.equal(init.method, 'POST');
        assert.equal(url.pathname, '/auth/token');
        sent.push(new URLSearchParams(String(init.body)).get('refresh_token')!);
        assert.ok(new Headers(init.headers).has('x-client-hash'));
        refreshes++;
        await new Promise((done) => setTimeout(done, 10));
        return Response.json({
          response: {
            access_token: 'mock-a' + refreshes,
            refresh_token: 'mock-r' + refreshes,
            expires_in: 3600,
          },
        });
      }
      reads++;
      const token = new Headers(init.headers).get('authorization');
      if (token === 'Bearer mock-a1') return Response.json({ error: 'expired' }, { status: 401 });
      assert.equal(token, 'Bearer mock-a2');
      return Response.json({ illust: art(32) });
    }),
  };
  const access = await Promise.all(Array.from({ length: 5 }, () => accessToken(env)));
  assert.equal(new Set(access).size, 1);
  assert.equal(refreshes, 1);
  assert.equal((await api(local('/v1/illust/detail?id=32'), env)).status, 200);
  assert.equal(reads, 2);
  assert.deepEqual(sent, ['mock-initial', 'mock-r1']);
  assert.equal(await accessToken(env, 'mock-a1'), 'mock-a2');
  const record = sqlite.prepare('SELECT * FROM pixiv_tokens').get();
  assert.equal(record?.owner, null);
  assert.doesNotMatch(JSON.stringify(record), /mock|test-secret/);
  await assert.rejects(
    accessToken({ ...env, TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') }),
    /authorization_unavailable/,
  );
  assert.equal(refreshes, 2);
});

test('failed rotation keeps the last good token, observes cooldown and does not retry POST', async (t) => {
  const { DB, sqlite } = database(t);
  let calls = 0;
  const env = {
    ...credentials,
    DB,
    request: mock(() => {
      calls++;
      if (calls === 1) return Response.json({ access_token: 'fixture-ok', expires_in: 3600 });
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }),
  };
  await accessToken(env);
  const sealed = sqlite.prepare('SELECT value FROM pixiv_tokens').get()?.value;
  await assert.rejects(accessToken(env, 'fixture-ok'), /authorization_expired/);
  await assert.rejects(accessToken(env, 'fixture-ok'), /authorization_cooldown/);
  assert.equal(calls, 2);
  assert.equal(sqlite.prepare('SELECT value FROM pixiv_tokens').get()?.value, sealed);
  await assert.rejects(accessToken({ PIXIV_REFRESH_TOKEN: 'x' }), /authorization_unavailable/);
  await assert.rejects(accessToken({ PIXIV_ACCESS_TOKEN: 'x' }, 'x'), /authorization_expired/);
});

test('guest requests identify this client and never expose an upstream denial page', async (t) => {
  const log = t.mock.method(console, 'warn', () => {});
  const response = await api(local('/v1/illust/search?word=privatequery'), {
    request: mock((url, init) => {
      assert.equal(url.hostname, 'www.pixiv.net');
      const headers = new Headers(init.headers);
      assert.match(headers.get('user-agent') || '', /^Pixiviz\//);
      assert.equal(headers.has('authorization'), false);
      return new Response('internal diagnostic', {
        status: 403,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'unavailable' });
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments),
    [['provider-denied', 'www.pixiv.net', 'html']],
  );
});

test('gateway denials fail closed without expiring grants or withdrawing a work', async (t) => {
  const { DB, sqlite } = database(t);
  const log = t.mock.method(console, 'warn', () => {});
  const path = local('/v1/illust/detail?id=125');
  let snapshot = '';
  let attempts = 0;
  const env = {
    DB,
    API_STORAGE: 'r2',
    ARCHIVE: {
      async get() {
        return snapshot ? { text: async () => snapshot } : null;
      },
      async put(_: string, body: string) {
        snapshot = body;
      },
      async delete() {
        snapshot = '';
      },
    },
    PIXIV_TOKEN_POOL: JSON.stringify([
      { id: 'one', accessToken: 'first' },
      { id: 'two', accessToken: 'second' },
    ]),
    request: mock((url, init) => {
      attempts++;
      assert.equal(url.hostname, 'app-api.pixiv.net');
      assert.equal(new Headers(init.headers).get('accept'), 'application/json');
      if (attempts === 2)
        return new Response('private', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge', 'cf-ray': 'fedcba9876543210-SIN' },
        });
      if (attempts === 3)
        return new Response('private', {
          status: 403,
          headers: { 'content-type': 'Text/HTML; charset=utf-8', 'cf-ray': 'private' },
        });
      return Response.json({ illust: art(125) });
    }),
  };
  assert.equal((await api(path, env)).status, 200);
  snapshot = JSON.stringify({ ...JSON.parse(snapshot), created: Date.now() - 3600000 });
  const original = snapshot;
  for (const attempt of [2, 3]) {
    const response = await api(path, env);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'unavailable' });
    assert.equal(attempts, attempt);
    assert.equal(snapshot, original);
    for (const table of ['art_withdrawals', 'pixiv_tokens']) {
      assert.equal(sqlite.prepare('SELECT count(*) n FROM ' + table).get()?.n, 0);
    }
  }
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments),
    [
      ['provider-denied', 'app-api.pixiv.net', 'challenge', 'fedcba9876543210-SIN'],
      ['provider-denied', 'app-api.pixiv.net', 'html'],
    ],
  );
  assert.equal((await api(path, env)).status, 200);
});

test('a historical withdrawal blocks fresh data without renewing the original timestamp', async (t) => {
  const { DB, sqlite } = database(t);
  const checked = Math.floor(Date.now() / 1000) - 600;
  sqlite.prepare('INSERT INTO art_withdrawals(id, checked) VALUES(?,?)').run(126, checked);
  const result = await api(local('/v1/illust/detail?id=126'), {
    DB,
    PIXIV_ACCESS_TOKEN: 'test',
    request: mock(() => Response.json({ illust: art(126) })),
  });
  assert.equal(result.status, 403);
  assert.deepEqual(await result.json(), { error: 'filtered', sensitive: true });
  assert.equal(sqlite.prepare('SELECT checked FROM art_withdrawals WHERE id=126').get()?.checked, checked);
});

test('auto mode does not change provider on a denial, deletion or rate limit', async () => {
  for (const status of [403, 404, 429]) {
    const hosts: string[] = [];
    const response = await api(local('/v1/illust/detail?id=42'), {
      PIXIV_ACCESS_TOKEN: 'fixture',
      request: mock((url) => {
        hosts.push(url.hostname);
        return new Response('private-provider-text', { status, headers: { 'Retry-After': '240' } });
      }),
    });
    assert.deepEqual(hosts, ['app-api.pixiv.net']);
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /provider-text/);
    if (status === 429) assert.equal(response.headers.get('Retry-After'), '240');
  }
  const calls: string[] = [];
  const result = await api(local('/v1/illust/detail?id=80'), {
    PIXIV_ACCESS_TOKEN: 'fixture',
    request: mock((url, init) => {
      calls.push(url.hostname);
      if (url.hostname === 'app-api.pixiv.net') return new Response('', { status: 401 });
      assert.equal(new Headers(init.headers).has('authorization'), false);
      return Response.json({ body: art(80) });
    }),
  });
  assert.deepEqual(calls, ['app-api.pixiv.net', 'www.pixiv.net']);
  assert.equal(result.headers.get('x-pixiviz-source'), 'web');
});

test('guest discovery paginates using integer IDs, safe mode and bounded GET retry', async () => {
  let visits = 0;
  const result = await fetchWeb(query('illust/related?id=51&page=2'), {
    request: mock((url) => {
      visits++;
      if (visits === 1) throw new TypeError('unreachable');
      if (url.pathname.endsWith('/init')) return Response.json({ body: { nextIds: [55, 56, 'not-an-id'] } });
      assert.equal(url.pathname, '/ajax/illust/recommend/illusts');
      assert.deepEqual(url.searchParams.getAll('illust_ids[]'), ['55', '56']);
      return Response.json({ body: { illusts: [art(55), art(56)] } });
    }),
  });
  assert.equal(visits, 3);
  assert.ok('illusts' in result.data && result.data.illusts.length === 2 && !result.data.has_more);
  await fetchWeb(query('illust/search?word=blue%2Fsky&target=tag'), {
    request: mock((url) => {
      assert.equal(url.searchParams.get('mode'), 'safe');
      assert.equal(url.searchParams.get('s_mode'), 's_tag');
      assert.equal(url.searchParams.get('word'), 'blue/sky');
      assert.equal(url.pathname, '/ajax/search/artworks/blue%2Fsky');
      return Response.json({ body: { illustManga: { data: [], lastPage: 1 } } });
    }),
  });
});

const pooled = (members: object[]) => ({
  PIXIV_MODE: 'app',
  API_STORAGE: 'off',
  PIXIV_TOKEN_POOL: JSON.stringify(members),
});
const memberA = { id: 'first', accessToken: 'value-one' };
const memberB = { id: 'second', accessToken: 'value-two' };
const detailRequest = (env: Credentials) => api(local('/v1/illust/detail?id=42'), env);
const authorized = (init: RequestInit) => new Headers(init.headers).get('authorization');
const okDetail = () => Response.json({ illust: art(42) });
const rotationSettings = {
  PIXIV_CLIENT_ID: credentials.PIXIV_CLIENT_ID,
  PIXIV_CLIENT_SECRET: credentials.PIXIV_CLIENT_SECRET,
  PIXIV_HASH_SECRET: credentials.PIXIV_HASH_SECRET,
  TOKEN_ENCRYPTION_KEY: credentials.TOKEN_ENCRYPTION_KEY,
};

test('invalid token pool configurations fail closed before any app or guest request', async () => {
  let sent = 0;
  const request = mock(() => {
    sent++;
    return okDetail();
  });
  assert.equal(hasPixivAuth({}), false);
  assert.equal(hasPixivAuth({ ...pooled([memberA]) }), true);
  assert.equal(
    hasPixivAuth(pooled(Array.from({ length: 16 }, (_, i) => ({ id: 'a' + i, accessToken: 'access-' + i })))),
    true,
  );
  const invalid = [
    { PIXIV_TOKEN_POOL: '{"private-value"' },
    { ...pooled([memberA]), PIXIV_ACCESS_TOKEN: 'legacy' },
    pooled([]),
    pooled([{ id: 'bad id', accessToken: 'secret' }]),
    pooled([{ id: 'a' }]),
    pooled([{ id: 'a', accessToken: 'secret', other: 'unknown' }]),
    pooled([{ id: 'a', accessToken: 'bad\nvalue' }]),
    pooled([memberA, { ...memberB, id: memberA.id }]),
    pooled([memberA, { ...memberB, accessToken: memberA.accessToken }]),
    pooled([
      { id: 'a', refreshToken: 'shared' },
      { id: 'b', refreshToken: 'shared' },
    ]),
    pooled([memberA, { id: 'b', refreshToken: 'missing-rotation-keys' }]),
    pooled(Array.from({ length: 17 }, (_, i) => ({ id: 'a' + i, accessToken: 'value-' + i }))),
  ];
  for (const config of invalid) {
    const result = await api(local('/v1/illust/detail?id=42'), { ...config, PIXIV_MODE: 'auto', request });
    assert.equal(result.status, 503);
    assert.deepEqual(await result.json(), { error: 'authorization_unavailable' });
  }
  assert.equal(sent, 0);
});

test('the pool distributes reads across independent encrypted leases and retains single-account rotations', async (t) => {
  const { DB, sqlite } = database(t);
  const grants: string[] = [],
    reads: string[] = [];
  const secretA = credentials.PIXIV_REFRESH_TOKEN,
    secretB = 'other-secret';
  const request = mock(async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.doesNotMatch(url.href, /mock|secret|issued|first|second/);
    const headers = new Headers(init.headers);
    if (url.hostname === 'oauth.secure.pixiv.net') {
      assert.equal(authorized(init), null);
      const token = new URLSearchParams(String(init.body)).get('refresh_token')!;
      grants.push(token);
      await new Promise((done) => setTimeout(done, 10));
      const prefix = token === secretA ? 'one' : 'two';
      return Response.json({
        access_token: 'issued-' + prefix,
        refresh_token: 'rolled-' + prefix,
        expires_in: 3600,
      });
    }
    assert.equal(url.hostname, 'app-api.pixiv.net');
    assert.equal(init.body, undefined);
    reads.push(authorized(init)!);
    headers.delete('authorization');
    assert.doesNotMatch(
      JSON.stringify(Object.fromEntries(headers)),
      /issued|mock|secret|first|second|rolled/,
    );
    return okDetail();
  });
  const entries = [
    { id: 'first', refreshToken: secretA },
    { id: 'second', refreshToken: secretB },
  ];
  const env = { ...pooled(entries), ...rotationSettings, DB, request };
  const [old, ...responses] = await Promise.all([
    accessToken({ ...credentials, DB, request }),
    ...Array.from({ length: 8 }, () => detailRequest(env)),
  ]);
  assert.equal(old, 'issued-one');
  assert.ok(responses.every((r) => r.status === 200));
  assert.deepEqual(grants.sort(), [secretA, secretB].sort());
  assert.equal(reads.filter((v) => v === 'Bearer issued-one').length, 4);
  assert.equal(reads.filter((v) => v === 'Bearer issued-two').length, 4);
  await detailRequest({ ...env, ...pooled([...entries].reverse()) });
  assert.equal(grants.length, 2);
  const rows = sqlite.prepare('SELECT * FROM pixiv_tokens').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.owner === null && row.value));
  assert.doesNotMatch(JSON.stringify(rows), /mock|secret|issued|rolled|first|second/);
});

test('only explicit credential rejection permits one failover after refreshing that account', async (t) => {
  const { DB } = database(t);
  const visits: string[] = [];
  let rotate = 0;
  const env = {
    ...pooled([{ id: 'primary', refreshToken: 'seed' }, memberB]),
    ...rotationSettings,
    DB,
    request: mock((url, init) => {
      if (url.hostname === 'oauth.secure.pixiv.net') {
        visits.push(new URLSearchParams(String(init.body)).get('refresh_token')!);
        return Response.json({
          access_token: 'issued-' + ++rotate,
          refresh_token: 'rolled',
          expires_in: 3600,
        });
      }
      const token = authorized(init)!;
      visits.push(token);
      return token === 'Bearer value-two' ? okDetail() : new Response(null, { status: 401 });
    }),
  };
  assert.equal((await detailRequest(env)).status, 200);
  assert.deepEqual(visits, ['seed', 'Bearer issued-1', 'rolled', 'Bearer issued-2', 'Bearer value-two']);
  visits.length = 0;
  assert.equal((await detailRequest({ ...env })).status, 200);
  assert.deepEqual(visits, ['Bearer value-two']);
  const rejected: string[] = [];
  const denied = await detailRequest({
    ...pooled([memberA, memberB, { id: 'last', accessToken: 'value-three' }]),
    request: mock((_url, init) => {
      rejected.push(authorized(init)!);
      return Response.json({ error: { message: 'Invalid access token' } }, { status: 400 });
    }),
  });
  assert.equal(denied.status, 503);
  assert.deepEqual(rejected, ['Bearer value-one', 'Bearer value-two']);
  assert.deepEqual(await denied.json(), { error: 'authorization_expired' });
});

test('refresh cooldown keeps unexpired access usable without replaying the failed POST', async (t) => {
  const { DB } = database(t);
  let renewals = 0,
    reads = 0;
  const env = {
    ...pooled([{ id: 'main', refreshToken: 'seed' }]),
    ...rotationSettings,
    DB,
    request: mock((url, init) => {
      if (url.hostname === 'oauth.secure.pixiv.net') {
        if (++renewals === 1) return Response.json({ access_token: 'still-valid', expires_in: 60 });
        return new Response(null, { status: 503 });
      }
      assert.equal(authorized(init), 'Bearer still-valid');
      reads++;
      return okDetail();
    }),
  };
  for (let i = 0; i < 3; i++) assert.equal((await detailRequest({ ...env })).status, 200);
  assert.equal(renewals, 2);
  assert.equal(reads, 3);
});

test('pool-wide throttling survives restart, and shorter deadlines cannot shorten it', async (t) => {
  const { DB, sqlite } = database(t);
  let calls = 0;
  const env = {
    ...pooled([memberA, memberB]),
    DB,
    request: mock(() => {
      calls++;
      return new Response(null, { status: 429, headers: { 'retry-after': '240' } });
    }),
  };
  const first = await detailRequest(env);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get('retry-after'), '240');
  assert.equal((await detailRequest({ ...env })).status, 429);
  sqlite.prepare('UPDATE pixiv_tokens SET retry_at=unixepoch()+10').run();
  const localLimit = await detailRequest(env);
  assert.equal(localLimit.status, 429);
  assert.ok(Number(localLimit.headers.get('retry-after')) >= 235);
  sqlite.prepare('UPDATE pixiv_tokens SET retry_at=unixepoch()+480').run();
  const sharedLimit = await detailRequest(env);
  assert.equal(sharedLimit.status, 429);
  assert.ok(Number(sharedLimit.headers.get('retry-after')) >= 475);
  assert.equal(calls, 1);
});

test('OAuth throttling pauses the whole pool even while an earlier access token remains usable', async (t) => {
  const { DB } = database(t);
  const calls: string[] = [];
  const env = {
    ...pooled([{ id: 'a', refreshToken: 'seed' }, memberB]),
    ...rotationSettings,
    DB,
    request: mock((url) => {
      calls.push(url.hostname);
      if (url.hostname === 'app-api.pixiv.net') return okDetail();
      if (calls.length === 1) return Response.json({ access_token: 'temporary', expires_in: 60 });
      return new Response(null, { status: 429, headers: { 'Retry-After': '7200' } });
    }),
  };
  assert.equal((await detailRequest(env)).status, 200);
  for (let i = 0; i < 2; i++) {
    const result = await detailRequest({ ...env });
    assert.equal(result.status, 429);
    assert.ok(Number(result.headers.get('retry-after')) >= 7195);
  }
  assert.deepEqual(calls, ['oauth.secure.pixiv.net', 'app-api.pixiv.net', 'oauth.secure.pixiv.net']);
});

test('the pool does not switch accounts on restricted content, HTTP denials, transport errors or malformed refreshes', async () => {
  for (const [status, body] of [
    [403, { error: 'invalid_token' }],
    [404, { error: 'invalid_token' }],
    [429, { error: 'invalid_token' }],
    [400, { error: 'invalid OAuth access_token parameter' }],
    [400, { error: 'invalid access token parameter' }],
    [400, { error: 'invalid_client' }],
    [200, { isR18: true, error: 'invalid_token' }],
    [200, { illust: { ...art(42), x_restrict: 1 } }],
  ] as const) {
    const tokens: string[] = [];
    const result = await detailRequest({
      ...pooled([memberA, memberB]),
      request: mock((_url, init) => {
        tokens.push(authorized(init)!);
        return Response.json(body, { status });
      }),
    });
    assert.equal(result.status, status === 200 ? 403 : status);
    assert.deepEqual(tokens, ['Bearer value-one']);
  }
  const attempts: string[] = [];
  const result = await detailRequest({
    ...pooled([memberA, memberB]),
    request: mock((_url, init) => {
      attempts.push(authorized(init)!);
      throw new TypeError('network');
    }),
  });
  assert.equal(result.status, 502);
  assert.deepEqual(attempts, ['Bearer value-one', 'Bearer value-one']);
  const { DB, sqlite } = database();
  try {
    const hosts: string[] = [];
    const invalid = await detailRequest({
      ...pooled([{ id: 'a', refreshToken: 'seed' }, memberB]),
      DB,
      ...rotationSettings,
      request: mock((url) => {
        hosts.push(url.hostname);
        return Response.json({ expires_in: 300 });
      }),
    });
    assert.equal(invalid.status, 503);
    assert.deepEqual(hosts, ['oauth.secure.pixiv.net']);
  } finally {
    sqlite.close();
  }
});
