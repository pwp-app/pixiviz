import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { api } from '../core/pixiv/api';
import { appUrl } from '../core/pixiv/app';
import { accessToken, type Credentials } from '../core/pixiv/token';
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
