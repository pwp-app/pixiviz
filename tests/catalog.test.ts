import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { api, cacheKey, activePolicy, type ApiEnv } from '../core/pixiv/api';
import {
  searchArtists,
  indexWorks,
  recommend,
  similar,
  withdraw,
  excludeWithdrawn,
} from '../core/pixiv/catalog';
import { parseQuery } from '../core/pixiv/query';
import { snapshots, storage, type Archive } from '../core/pixiv/storage';
import { art, database, local, mock } from './fixtures';

test('D1 binary pools handle resizing, collisions and deletions without scans', async (t) => {
  const { DB, sqlite } = database(t);
  const cache = snapshots(DB);
  assert.ok(storage({ DB }));
  assert.throws(() => storage({ API_STORAGE: 'r2', DB }), /invalid_storage/);
  const key = 'public/v3/illust/detail/000000aa.json';
  const other = 'public/v3/illust/detail/111100aa.json';
  for (const size of [500, 12000, 80000, 1000]) {
    const data = randomBytes(size).toString('hex');
    await cache.put(key, data);
    assert.equal(await (await cache.get(key))?.text(), data);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 1);
  }
  await cache.put(other, 'second');
  assert.equal(await cache.get(key), null);
  await cache.delete(key);
  assert.equal(await (await cache.get(other))?.text(), 'second');
  await cache.delete(other);
  assert.equal(await cache.get(other), null);
  await assert.rejects(cache.put(key, randomBytes(600000).toString('base64')), /too_large/);
  assert.equal(storage({ API_STORAGE: 'off', DB }), undefined);
});

test('bounded topic index filters policy, age, repeat authors, hash collisions and withdrawals', async (t) => {
  const { DB, sqlite } = database(t);
  const seed = art(2000);
  const others = Array.from({ length: 22 }, (_, i) => art(2001 + i));
  const crowd = others.map((item) => ({ ...item, user: seed.user }));
  assert.equal(similar(seed, crowd).length, 2);
  assert.equal(similar(seed, [art(9, { tags: [{ name: '橙' }] }), seed]).length, 0);
  const collection = { illusts: [seed, ...others], has_more: true };
  await indexWorks(DB, 'A', collection);
  const changes = () => sqlite.prepare('SELECT total_changes() AS n').get()?.n;
  const first = changes();
  await indexWorks(DB, 'A', collection);
  assert.equal(changes(), first);
  const result = await recommend(DB, 'A', 2000);
  assert.equal(result.length, 22);
  assert.ok(!JSON.stringify(result).includes('img-original'));
  assert.ok(!JSON.stringify(result).includes('湖畔的树'));
  assert.deepEqual(await recommend(DB, 'B', 2000), []);
  await withdraw(DB, [2001]);
  await indexWorks(DB, 'A', collection);
  await excludeWithdrawn(DB, collection);
  assert.ok(!collection.illusts.some((item) => item.id === 2001));
  assert.ok(!(await recommend(DB, 'A', 2000)).some((item) => item.id === 2001));
  const replacement = { illust: art(2002 + 16384, { tags: [{ name: '草' }] }) };
  const before = changes();
  await indexWorks(DB, 'A', replacement);
  assert.equal(changes(), before);
  assert.ok((await recommend(DB, 'A', 2000)).some((item) => item.id === 2002));
  assert.deepEqual(await recommend(DB, 'A', replacement.illust.id), []);
  sqlite.exec('UPDATE art_cards SET checked=checked-10800 WHERE id=2002');
  await indexWorks(DB, 'A', replacement);
  assert.ok(!(await recommend(DB, 'A', 2000)).some((item) => item.id === 2002));
  sqlite.exec('UPDATE art_cards SET checked=checked-86401');
  assert.deepEqual(await recommend(DB, 'A', 2000), []);
});

test('a policy change can replace colliding card and topic slots in one gallery write', async (t) => {
  const { DB, sqlite } = database(t);
  const previous = art(121);
  // The card slot repeats every 16384 IDs, the position within a topic every 24.
  const replacement = art(previous.id + 49152);
  const contender = art(replacement.id + 49152);
  const seed = art(122, { tags: [{ name: '湖' }] });
  await indexWorks(DB, 'A', { illust: previous });
  const gallery = { illusts: [seed, replacement, contender, art(123, { tags: [] })], has_more: false };
  await indexWorks(DB, 'B', gallery);
  await indexWorks(DB, 'B', gallery);
  assert.deepEqual(
    sqlite
      .prepare('SELECT id FROM art_cards ORDER BY slot')
      .all()
      .map((row) => row.id),
    [replacement.id, seed.id, 123],
  );
  assert.deepEqual(
    (await recommend(DB, 'B', seed.id)).map((item) => item.id),
    [replacement.id],
  );
});

test('rechecking an expired work updates its tags while retaining its author topic', async (t) => {
  const { DB, sqlite } = database(t);
  const work = art(301, { tags: [{ name: '湖' }] });
  const oldSeed = art(302, { tags: work.tags });
  const newSeed = art(303, { tags: [{ name: '星空' }] });
  await indexWorks(DB, 'A', { illusts: [oldSeed, newSeed, work], has_more: false });
  const related = async (id: number) => (await recommend(DB, 'A', id)).map((item) => item.id);
  assert.deepEqual(await related(oldSeed.id), [work.id]);
  assert.deepEqual(await related(newSeed.id), []);
  sqlite.prepare('UPDATE art_cards SET checked=checked-10800 WHERE id=?').run(work.id);
  const updated = { illust: { ...work, tags: newSeed.tags } };
  await indexWorks(DB, 'A', updated);
  await indexWorks(DB, 'A', updated);
  assert.deepEqual(await related(oldSeed.id), []);
  assert.deepEqual(await related(newSeed.id), [work.id]);
});

test('a real API miss fills D1, then local recommendations skip upstream entirely', async (t) => {
  const { DB } = database(t);
  const seed = art(400);
  const items = Array.from({ length: 20 }, (_, i) => art(401 + i));
  let calls = 0;
  const env = {
    DB,
    request: mock((u) => {
      calls++;
      if (u.pathname.includes('recommend'))
        return Response.json({ body: { illusts: items, nextIds: [600] } });
      return Response.json({ body: seed });
    }),
  };
  const detail = local('/v1/illust/detail?id=400');
  assert.equal((await api(detail, env)).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal((await api(detail, env)).headers.get('x-pixiviz-cache'), 'hit');
  const related = local('/v1/illust/related?id=400&local=1');
  const remote = await api(related, env);
  assert.equal(remote.headers.get('x-pixiviz-source'), 'web');
  assert.equal((await remote.json()).illusts.length, 20);
  const next = await api(related, env);
  assert.equal(next.headers.get('x-pixiviz-source'), 'catalog');
  const body = await next.json();
  assert.equal(body.local_only, true);
  assert.equal(body.has_more, true);
  assert.equal(body.illusts.length, 20);
  assert.equal(calls, 2);
  const upstream = await api(local('/v1/illust/related?id=400&page=1'), env);
  assert.equal(upstream.headers.get('x-pixiviz-source'), 'web');
  assert.equal(upstream.headers.get('x-pixiviz-cache'), 'hit');
  assert.equal(calls, 2);
  await withdraw(DB, [400]);
  assert.equal((await api(detail, env)).status, 403);
  assert.equal((await api(related, env)).status, 403);
});

test('R2 opt-in, policy isolation, stale-if-error and authoritative removal', async () => {
  const map = new Map<string, string>();
  const ARCHIVE: Archive = {
    async put(key, value) {
      map.set(key, value);
    },
    async get(key) {
      return map.has(key) ? { text: async () => map.get(key)! } : null;
    },
    async delete(key) {
      map.delete(key);
    },
  };
  const req = local('/v1/illust/detail?id=12345');
  const env: ApiEnv = {
    ARCHIVE,
    API_STORAGE: 'r2',
    request: mock(() => Response.json({ body: art(12345) })),
  };
  const q = parseQuery(new URL(req.url));
  const key = cacheKey(q, activePolicy(env).policy);
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'hit');
  const value = JSON.parse(map.get(key)!);
  assert.equal('subject' in value, false);
  assert.notEqual(cacheKey(q, activePolicy({ ...env, OPENROUTER_API_KEY: 'mock' }).policy), key);
  value.created -= 3600000;
  map.set(key, JSON.stringify(value));
  env.request = mock(() => new Response(null, { status: 429 }));
  const stale = await api(req, env);
  assert.equal(stale.headers.get('x-pixiviz-cache'), 'stale');
  assert.equal(stale.headers.get('cache-control'), 'no-cache');
  env.request = mock(() => new Response(null, { status: 404 }));
  assert.equal((await api(req, env)).status, 404);
  assert.equal(map.size, 0);
  value.data.illust.x_restrict = 1;
  value.created = Date.now();
  map.set(key, JSON.stringify(value));
  assert.equal((await api(req, env)).status, 404);
  env.request = mock(() => Response.json({ body: art(12345) }));
  ARCHIVE.put = async () => {
    throw Error('bucket unavailable');
  };
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'write-failed');
});

test('guest artist search uses the approved prefix index and returns a marked subset', async (t) => {
  const { DB, sqlite } = database(t);
  const env: ApiEnv = { DB, request: mock(() => assert.fail('No guest API for name search')) };
  const policy = activePolicy(env).policy;
  const artist = { ...art(301).user, name: 'Ｈana画室' };
  const cards = {
    illusts: [
      art(301, { user: artist }),
      art(302, { user: artist }),
      art(303, { user: { ...artist, id: 2, name: 'hannah' } }),
    ],
    has_more: false,
  };
  await indexWorks(DB, policy, cards);
  await withdraw(DB, [302]);
  const result = await api(local('/v1/user/search?keyword=HAn'), env);
  const body = await result.json();
  assert.equal(result.status, 200);
  assert.equal(body.local_only, true);
  assert.equal(body.user_previews.length, 2);
  assert.deepEqual(
    body.user_previews[0].illusts.map((item: { id: number }) => item.id),
    [301],
  );
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  sqlite.exec('UPDATE art_cards SET checked=checked-86401');
  assert.deepEqual((await (await api(local('/v1/user/search?keyword=ha'), env)).json()).user_previews, []);
});

test('a slot collision cannot erase a withdrawal or suppress a different allowed card', async (t) => {
  const { DB, sqlite } = database(t);
  const ids = [201, 201 + 16384, 201 + 2 * 16384];
  const works = ids.map((id) => art(id));
  const collection = { illusts: [works[2], works[1], works[0]], has_more: false };
  await indexWorks(DB, 'A', collection);
  await withdraw(DB, [ids[1], ids[0]]);
  await indexWorks(DB, 'A', { illusts: [works[0], works[1]], has_more: false });
  await excludeWithdrawn(DB, collection);
  assert.deepEqual(
    collection.illusts.map((a) => a.id),
    [ids[2]],
  );
  assert.equal(sqlite.prepare('SELECT id FROM art_cards').get()?.id, ids[2]);
  for (const work of works.slice(0, 2))
    await assert.rejects(excludeWithdrawn(DB, { illust: work }), /filtered/);
  sqlite.exec('UPDATE art_withdrawals SET checked=checked-88000');
  await withdraw(DB, [800]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM art_withdrawals').get()?.n, 1);
});

test('guest name search uses the indexed local prefix, deduplicates users and honors withdrawals', async (t) => {
  const { DB } = database(t);
  let count = 0;
  const env: ApiEnv = {
    DB,
    request: mock(() => {
      count++;
      return new Response('offline', { status: 500 });
    }),
  };
  const policy = activePolicy(env).policy;
  const user = { ...art(999).user, name: 'Ｍorning Art' };
  await indexWorks(DB, policy, {
    illusts: [art(101, { user }), art(102, { user }), art(201)],
    has_more: false,
  });
  await withdraw(DB, [101]);
  const users = await searchArtists(DB, policy, 'morn', 1);
  assert.deepEqual(
    users.user_previews.map((p) => p.illusts.map((w) => w.id)),
    [[102]],
  );
  assert.equal((await searchArtists(DB, policy, '%', 1)).user_previews.length, 0);
  const path = local('/v1/user/search?keyword=Morning');
  const response = await api(path, env);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(users)));
  assert.equal(count, 0);
  // Authenticated Pixiv can be temporarily unavailable. In auto mode the
  // host serves only cards approved under the matching policy.
  env.PIXIV_ACCESS_TOKEN = 'test';
  await indexWorks(DB, activePolicy(env).policy, { illust: art(102, { user }) });
  assert.equal((await api(path, env)).headers.get('x-pixiviz-source'), 'catalog');
  assert.equal(count, 1);
});

test('requesting animation metadata for a still must not withdraw the artwork', async (t) => {
  const { DB } = database(t);
  const env = { DB, request: mock(() => Response.json({ body: art(744) })) };
  assert.equal((await api(local('/v1/ugoira/meta?id=744'), env)).status, 404);
  assert.equal((await api(local('/v1/illust/detail?id=744'), env)).status, 200);
});

test('memoized D1 snapshots still honor fresh withdrawals and purge corrupted rows', async (t) => {
  const { DB, sqlite } = database(t);
  let upstreamCalls = 0;
  const env: ApiEnv = {
    DB,
    PIXIV_MODE: 'web',
    DECISION_MODE: 'off',
    request: mock((url) => {
      upstreamCalls++;
      if (url.pathname === '/ranking.php') {
        return Response.json({
          date: '20261210',
          contents: [art(9101, { sanity_level: 2 }), art(9102, { sanity_level: 2 })],
        });
      }
      return Response.json({ body: { illusts: [art(9101), art(9102)] } });
    }),
  };
  const rankReq = local('/v1/illust/rank?mode=day');
  assert.equal((await api(rankReq, env)).headers.get('x-pixiviz-cache'), 'miss');
  const hit1 = await api(rankReq, env);
  assert.equal(hit1.headers.get('x-pixiviz-cache'), 'hit');
  assert.deepEqual(
    (await hit1.json()).illusts.map((w: { id: number }) => w.id),
    [9101, 9102],
  );
  // Withdrawing an item must filter memoized D1 snapshot reads without mutating the cached template.
  await withdraw(DB, [9101]);
  const hit2 = await api(rankReq, env);
  assert.equal(hit2.headers.get('x-pixiviz-cache'), 'hit');
  assert.deepEqual(
    (await hit2.json()).illusts.map((w: { id: number }) => w.id),
    [9102],
  );
  assert.equal(upstreamCalls, 1);

  // Corrupted binary snapshot rows are purged and recovered from upstream.
  sqlite.exec("UPDATE api_snapshots SET body=X'000102'");
  const recovered = await api(rankReq, env);
  assert.equal(recovered.headers.get('x-pixiviz-cache'), 'miss');
  assert.equal(upstreamCalls, 2);
  assert.deepEqual(
    (await recovered.json()).illusts.map((w: { id: number }) => w.id),
    [9102],
  );
});
