import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { edgeCache } from '../core/edge';
import { Failure } from '../core/http';
import { activePolicy, api, type ApiEnv } from '../core/pixiv/api';
import { archivedDetail, archivedFeed, saveArtworks, type ArtworkBucket } from '../core/pixiv/artworks';
import { withdraw } from '../core/pixiv/catalog';
import { parseQuery } from '../core/pixiv/query';
import { art, database, local } from './fixtures';

const query = (path: string) => parseQuery(new URL('/v1/' + path, 'https://gallery.test'));
const rank = query('illust/rank');
const detail = (id: number) => query('illust/detail?id=' + id);
const list = (start: number, n: number) => ({
  illusts: Array.from({ length: n }, (_, i) => art(start + i, { rank: i + 1 })),
  has_more: true,
  date: '2026-12-21',
});
function setup(t: TestContext) {
  const { sqlite, DB } = database(t);
  const objects = new Map<string, Uint8Array>();
  const calls = { gets: 0, puts: 0, deletes: 0 };
  const ARTWORKS: ArtworkBucket = {
    async put(key, bytes) {
      calls.puts++;
      objects.set(key, bytes);
      return {};
    },
    async get(key) {
      calls.gets++;
      const bytes = objects.get(key);
      return bytes
        ? {
            size: bytes.length,
            async arrayBuffer() {
              return bytes.slice().buffer;
            },
          }
        : null;
    },
    async delete(keys) {
      calls.deletes++;
      for (const key of keys) objects.delete(key);
    },
  };
  const env: ApiEnv = { DB, ARTWORKS };
  const count = (table: string) => sqlite.prepare('SELECT count(*) n FROM ' + table).get()?.n;
  const budget = () => sqlite.prepare('SELECT used,puts FROM artwork_state').get();
  return { env, sqlite, DB, objects, calls, ARTWORKS, count, budget };
}

test('only reviewed public fields and IDs can enter pending rows, packs and feed order', async (t) => {
  const { env, DB, sqlite, objects, budget, count } = setup(t);
  const extra = { ...art(701), reviewExplanation: 'private-marker' };
  const denied = { ...art(702), isSensitive: true };
  await saveArtworks(env, detail(702), 'a', { illust: denied });
  await saveArtworks(env, detail(703), 'a', { illust: extra });
  await saveArtworks(env, query('illust/search?word=lake'), 'a', list(750, 20));
  await saveArtworks(env, rank, 'a', { ...list(750, 20), local_only: true });
  assert.equal(budget()?.used, 0);
  await withdraw(DB, [704]);
  const mixed = { illusts: [extra, art(702), denied, art(703, { title: 'R18' }), art(704)], has_more: true };
  await saveArtworks(env, rank, 'a', mixed);
  assert.equal(count('artwork_pending'), 1);
  const pending = sqlite.prepare('SELECT id,body FROM artwork_pending').get()!;
  assert.equal(pending.id, 701);
  assert.doesNotMatch(String(pending.body), /private-marker/);
  assert.deepEqual(JSON.parse(String(sqlite.prepare('SELECT items FROM artwork_feeds').get()?.items)), [
    [701, 0],
  ]);
  const candidates = [
    ...mixed.illusts,
    { ...art(705), evidence: 'private-marker' },
    ...list(800, 16).illusts,
  ];
  await saveArtworks(env, query('illust/rank?page=2'), 'a', { illusts: candidates, has_more: true });
  assert.equal(objects.size, 1);
  const body = inflateRawSync([...objects.values()][0]).toString();
  assert.doesNotMatch(body, /private-marker/);
  assert.deepEqual(
    JSON.parse(body).map((a: { id: number }) => a.id),
    [705, ...list(800, 16).illusts.map((a) => a.id)],
  );
  assert.equal(budget()?.used, 18);
});

test('pinned searches, filtered-empty results and local fallbacks do not fill any shared stores', async (t) => {
  const { env, count, budget } = setup(t);
  env.publicSource = {
    origin: 'https://node.test',
    async read(q) {
      if (q.word) return { source: 'node', data: list(900, 25) };
      if (q.page === 2) return { source: 'node', data: { ...list(910, 20), local_only: true } };
      return { source: 'node', rejected: [915], data: list(915, 1) };
    },
  };
  for (const path of ['illust/search?word=lake', 'illust/rank', 'illust/rank?page=2']) {
    const res = await api(local('/v1/' + path), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-pixiviz-cache'), 'off');
    if (path === 'illust/rank') assert.deepEqual((await res.json()).illusts, []);
  }
  for (const table of [
    'artwork_pending',
    'artwork_packs',
    'artwork_index',
    'artwork_feeds',
    'art_cards',
    'api_snapshots',
  ])
    assert.equal(count(table), 0);
  assert.equal(budget()?.used, 0);
  assert.equal(count('art_withdrawals'), 1);
});

test('deduplicates across pages and batches detail upgrades without downgrading on later lists', async (t) => {
  const { env, sqlite, objects, calls, count, budget } = setup(t);
  const page = list(1001, 50);
  await saveArtworks(env, rank, 'a', { ...page, illusts: [...page.illusts, page.illusts[0]] });
  assert.equal(count('artwork_pending'), 0);
  assert.equal(count('artwork_index'), 50);
  assert.equal(calls.puts, 1);
  assert.equal(await archivedDetail(env, 'a', 1001, 1800), undefined);
  await saveArtworks(env, detail(1001), 'a', { illust: art(1001, { caption: 'full' }) });
  await saveArtworks(env, rank, 'a', page);
  assert.equal((await archivedDetail(env, 'a', 1001, 1800))?.data.illust.caption, 'full');
  sqlite.exec('UPDATE artwork_state SET next_check=unixepoch()-1');
  await saveArtworks(env, query('user/illusts?id=888'), 'a', list(1051, 50));
  assert.equal(count('artwork_pending'), 0);
  assert.equal(count('artwork_index'), 100);
  assert.equal(calls.puts, 3);
  assert.equal(calls.gets, 0);
  assert.equal(budget()?.used, 101);
  const [key, bytes] = [...objects][0];
  assert.match(key, /^works\/v1\/.+\.deflate$/);
  const data = JSON.parse(inflateRawSync(bytes).toString());
  assert.equal(data.length, 50);
  assert.equal(data[0].rank, undefined);
  assert.equal(data[0].caption, art(1001).caption);
  assert.equal(sqlite.prepare('SELECT sum(refs) refs FROM artwork_packs').get()?.refs, 100);
  const before = sqlite.prepare('SELECT total_changes() n').get()?.n;
  await saveArtworks(env, rank, 'a', page);
  await saveArtworks(env, detail(1001), 'a', { illust: art(1001, { caption: 'full' }) });
  assert.equal(sqlite.prepare('SELECT total_changes() n').get()?.n, before);
  assert.equal(calls.gets, 0);
  assert.equal(await archivedDetail(env, 'b', 1001, 1800), undefined);
  const cache = new Map<string, Response>();
  env.edge = edgeCache('https://gallery.test', () => {}, {
    async put(k, r) {
      cache.set(k, r);
    },
    async match(k) {
      return cache.get(k)?.clone();
    },
    async delete(k) {
      return cache.delete(k);
    },
  });
  const feed = await archivedFeed(env, 'a', rank);
  assert.equal(feed?.illusts.length, 50);
  assert.equal(feed?.illusts[0].rank, 1);
  assert.equal(feed?.date, page.date);
  assert.equal((await archivedDetail(env, 'a', 1001, 1800))?.data.illust.caption, 'full');
  assert.equal(calls.gets, 2);
  await withdraw(env.DB, [1001]);
  sqlite.exec('DELETE FROM art_withdrawals');
  assert.equal(await archivedDetail(env, 'a', 1001, 1800), undefined);
  assert.equal((await archivedFeed(env, 'a', rank))?.illusts.length, 49);
  assert.equal(calls.gets, 2);
  assert.equal(sqlite.prepare('SELECT sum(refs) refs FROM artwork_packs').get()?.refs, 99);
});

test('refreshes by age and digest, publishes only after success and collects unused objects', async (t) => {
  const { env, sqlite, calls, ARTWORKS, objects, count } = setup(t);
  const save = (caption: string) => saveArtworks(env, detail(233), 'A', { illust: art(233, { caption }) });
  await save('first');
  sqlite.exec(
    'UPDATE artwork_state SET next_check=unixepoch()-1; UPDATE artwork_pending SET checked=checked-901',
  );
  const put = ARTWORKS.put;
  ARTWORKS.put = async () => {
    throw Error('busy');
  };
  await assert.rejects(save('first'), /busy/);
  assert.equal(count('artwork_index'), 0);
  assert.equal((await archivedDetail(env, 'A', 233, 1800))?.data.illust.caption, 'first');
  ARTWORKS.put = put;
  sqlite.exec('UPDATE artwork_state SET lease=0');
  await save('first');
  assert.equal(calls.puts, 1);
  await save('later');
  assert.equal(count('artwork_pending'), 0);
  sqlite.exec('UPDATE artwork_index SET checked=checked-86402');
  await save('first');
  assert.equal(calls.puts, 1);
  assert.ok(await archivedDetail(env, 'A', 233, 1800));
  sqlite.exec('UPDATE artwork_index SET checked=checked-3601');
  await save('later');
  assert.equal((await archivedDetail(env, 'A', 233, 1800))?.data.illust.caption, 'later');
  sqlite.exec(
    'UPDATE artwork_state SET next_check=unixepoch()-1; UPDATE artwork_pending SET checked=checked-901; UPDATE artwork_packs SET created=created-3601',
  );
  await save('later');
  assert.equal(calls.puts, 2);
  assert.equal(calls.deletes, 1);
  assert.equal(objects.size, 1);
  assert.equal(count('artwork_packs'), 1);
  assert.equal(count('artwork_index'), 1);
  assert.equal((await archivedDetail(env, 'A', 233, 1800))?.data.illust.caption, 'later');
});

test('daily caps, policy separation, concurrent flush and withdrawals during PUT', async (t) => {
  const { env, DB, sqlite, calls, ARTWORKS, budget, count } = setup(t);
  for (const value of ['0', 'bad', '1e9']) {
    await saveArtworks({ ...env, ARTWORK_DAILY_LIMIT: value }, rank, 'a', list(1, 3));
  }
  assert.equal(count('artwork_pending'), 0);
  env.ARTWORK_DAILY_LIMIT = '4';
  await Promise.all([saveArtworks(env, rank, 'a', list(1, 3)), saveArtworks(env, rank, 'a', list(4, 3))]);
  assert.equal(count('artwork_pending'), 4);
  assert.equal(budget()?.used, 4);
  sqlite.exec('UPDATE artwork_state SET day=day-1');
  env.ARTWORK_DAILY_LIMIT = '500';
  const put = ARTWORKS.put;
  ARTWORKS.put = async (key, bytes) => {
    await withdraw(DB, [1]);
    await saveArtworks(env, detail(2), 'a', { illust: art(2, { caption: 'new' }) });
    return put(key, bytes);
  };
  for (let i = 0; i < 8; i++) await saveArtworks(env, rank, 'a', list(10 + i * 12, 12));
  assert.equal(count('artwork_index'), 98);
  assert.equal(count('artwork_pending'), 1);
  assert.equal(calls.puts, 1);
  assert.equal(budget()?.used, 97);
  assert.equal((await archivedDetail(env, 'a', 2, 1800))?.data.illust.caption, 'new');
  assert.equal(await archivedFeed(env, 'b', rank), undefined);
  await saveArtworks(env, rank, 'a', list(1, 1));
  assert.equal(sqlite.prepare('SELECT id FROM artwork_pending WHERE id=1').get(), undefined);
});

test('live-only archive and failure hierarchy for rank, recommendations and detail', async (t) => {
  const { env, sqlite, count, calls } = setup(t);
  let failed: Failure | undefined;
  let partial = false;
  const seen: string[] = [];
  env.publicSource = {
    origin: 'https://node.test',
    async read(q) {
      seen.push(q.route);
      if (failed) throw failed;
      return {
        source: 'node',
        localReviewOnly: partial,
        data:
          q.route === 'illust/detail'
            ? { illust: art(Number(q.id), { caption: 'detail' }) }
            : list(q.route === 'illust/rank' ? 500 : 600, 3),
      };
    },
  };
  const get = (path: string) => api(local('/v1/' + path), env);
  const related = 'illust/related?id=500';
  const one = 'illust/detail?id=500';
  partial = true;
  await get(one);
  assert.equal(count('artwork_pending'), 0);
  partial = false;
  await get('illust/rank');
  await get('illust/rank');
  await get(related);
  await get(one);
  assert.deepEqual(seen, ['illust/detail', 'illust/rank', 'illust/related', 'illust/detail']);
  assert.equal(count('artwork_pending'), 6);
  assert.equal(calls.puts, 0);
  sqlite.exec('DELETE FROM api_snapshots; DELETE FROM art_cards');
  failed = new Failure(502, 'upstream_unavailable');
  const hot = await get(one);
  assert.equal(hot.headers.get('x-pixiviz-source'), 'archive');
  assert.equal(hot.headers.get('x-pixiviz-cache'), 'hit');
  assert.equal(seen.length, 4);
  sqlite.exec('UPDATE artwork_pending SET checked=checked-2000');
  for (const path of [one, 'illust/rank', related, related + '&local=1']) {
    const result = await get(path);
    assert.equal(result.headers.get('x-pixiviz-cache'), 'stale');
    assert.equal(result.headers.get('cache-control'), 'no-cache');
    assert.equal(result.headers.get('x-pixiviz-source'), 'archive');
    const data = await result.json();
    if (path === one) assert.equal(data.illust.caption, 'detail');
    else {
      assert.equal(data.has_more, false);
      assert.equal(data.local_only, true);
      assert.deepEqual(
        data.illusts.map((item: { id: number }) => item.id),
        path === 'illust/rank' ? [500, 501, 502] : [600, 601, 602],
      );
    }
  }
  for (const path of [
    'illust/detail?id=501',
    'illust/rank?page=2',
    'illust/rank?date=2026-12-21',
    'illust/rank?mode=week',
    related + '&page=2',
  ])
    assert.equal((await get(path)).status, 502);
  assert.equal(count('api_snapshots'), 0);
  env.PUBLIC_NODE_REVISION = 'v2';
  assert.equal((await get('illust/rank')).status, 502);
  delete env.PUBLIC_NODE_REVISION;
  for (const reason of [
    new Failure(403, 'filtered'),
    new Failure(503, 'moderation_unavailable'),
    new Failure(503, 'authorization_expired'),
    new Failure(429, 'rate_limited'),
  ]) {
    failed = reason;
    assert.equal((await get('illust/rank')).status, reason.status);
  }
  failed = new Failure(404, 'not_found');
  assert.equal((await get(one)).status, 404);
  assert.equal(await archivedDetail(env, activePolicy(env).policy, 500, 86400), undefined);
  assert.equal(count('artwork_feeds'), 1);
  failed = new Failure(502, 'upstream_unavailable');
  sqlite.exec('UPDATE artwork_feeds SET checked=checked-604801');
  assert.equal((await get('illust/rank')).status, 502);
});

test('cold recommendation fallback uses same-policy seed and similar daily candidates, never the entire ranking', async (t) => {
  const { env, sqlite } = setup(t);
  const data = list(6001, 18);
  data.illusts[3] = art(6004, { tags: [{ name: '海洋' }] });
  await saveArtworks(env, rank, 'a', data);
  const related = query('illust/related?id=6001');
  const backup = await archivedFeed(env, 'a', related);
  assert.equal(backup?.illusts.length, 16);
  assert.ok(!backup.illusts.some((item) => [6001, 6004].includes(item.id)));
  assert.equal(await archivedFeed(env, 'a', query('illust/related?id=99999')), undefined);
  assert.equal(await archivedFeed({ ...env, RECOMMENDATIONS: 'off' }, 'a', related), undefined);
  sqlite.exec('UPDATE artwork_index SET checked=checked-604801');
  assert.equal(await archivedFeed(env, 'a', related), undefined);
});

test('a fragmented feed fetches at most four unique R2 packs and ignores corrupted data', async (t) => {
  const { env, objects, calls } = setup(t);
  for (let i = 0; i < 6; i++)
    await saveArtworks(env, query('user/illusts?id=221'), 'a', list(8001 + i * 20, 20));
  const data = { illusts: Array.from({ length: 6 }, (_, i) => art(8001 + i * 20)), has_more: false };
  await saveArtworks(env, rank, 'a', data);
  assert.equal(calls.gets, 0);
  objects.set([...objects.keys()][0], new Uint8Array([1, 2, 3]));
  const feed = await archivedFeed(env, 'a', rank);
  assert.equal(calls.gets, 4);
  assert.deepEqual(
    feed?.illusts.map((item) => item.id),
    [8021, 8041, 8061],
  );
});

test('D1-only deployments can fall back to approved cards without mixing pages or periods', async (t) => {
  const { env, sqlite } = setup(t);
  delete env.ARTWORKS;
  let offline = false;
  env.publicSource = {
    origin: 'https://node.test',
    async read() {
      if (offline) throw new Failure(502, 'upstream_unavailable');
      return { source: 'node', data: list(77000, 6) };
    },
  };
  const get = (path: string) => api(local('/v1/' + path), env);
  await get('illust/rank');
  sqlite.exec('DELETE FROM api_snapshots');
  offline = true;
  for (const route of ['illust/rank', 'illust/related?id=77000']) {
    const res = await get(route);
    assert.equal(res.headers.get('x-pixiviz-cache'), 'stale');
    assert.equal(res.headers.get('x-pixiviz-source'), 'catalog');
    assert.equal((await res.json()).illusts.length, route === 'illust/rank' ? 6 : 5);
  }
  assert.equal((await get('illust/rank?mode=month')).status, 502);
  assert.equal((await get('illust/rank?page=2')).status, 502);
  await withdraw(env.DB, [77000]);
  assert.equal((await get('illust/related?id=77000')).status, 403);
});

test('R2 PUT ceiling and bounded inbox survive an outage and reset on the next UTC day', async (t) => {
  const { env, sqlite, calls, count, budget } = setup(t);
  sqlite.exec('UPDATE artwork_state SET day=unixepoch()/86400,puts=2000');
  for (let i = 0; i < 18; i++) await saveArtworks(env, rank, 'a', list(10001 + 15 * i, 15));
  await saveArtworks(env, rank, 'a', list(20001, 25));
  assert.equal(count('artwork_pending'), 256);
  assert.equal(count('artwork_index'), 0);
  assert.equal(calls.puts, 0);
  assert.equal(budget()?.puts, 2000);
  sqlite.exec('UPDATE artwork_state SET day=day-1');
  await saveArtworks(env, rank, 'a', list(20001, 25));
  assert.equal(calls.puts, 2);
  assert.equal(count('artwork_index'), 125);
  assert.equal(count('artwork_pending'), 156);
  assert.equal(budget()?.puts, 2);
});

test('a slow direct list upload loses to a concurrent detail or withdrawal', async (t) => {
  const { env, DB, sqlite, count, ARTWORKS } = setup(t);
  const put = ARTWORKS.put;
  ARTWORKS.put = async (key, bytes) => {
    await saveArtworks(env, detail(12301), 'a', { illust: art(12301, { caption: 'newer' }) });
    await withdraw(DB, [12302]);
    return put(key, bytes);
  };
  await saveArtworks(env, rank, 'a', list(12301, 25));
  assert.equal(count('artwork_pending'), 1);
  assert.equal(count('artwork_index'), 23);
  assert.equal(sqlite.prepare('SELECT refs FROM artwork_packs').get()?.refs, 23);
  const order: number[][] = JSON.parse(
    String(sqlite.prepare('SELECT items FROM artwork_feeds').get()?.items),
  );
  assert.ok(!order.some(([id]) => id === 12302));
  const saved = await archivedFeed(env, 'a', rank);
  assert.equal(saved?.illusts[0].caption, 'newer');
  assert.ok(!saved?.illusts.some((item) => item.id === 12302));
});
