import test from 'node:test';
import assert from 'node:assert/strict';
import { edgeCache } from '../core/edge';
import { api, type ApiEnv } from '../core/pixiv/api';
import { withdraw } from '../core/pixiv/catalog';
import { reserveSnapshot } from '../core/pixiv/storage';
import { forecast, traffic } from '../scripts/storage-cost';
import { art, database, local, mock } from './fixtures';

function setup() {
  const map = new Map<string, Response>();
  const edge = edgeCache('https://gallery.test', () => {}, {
    async match(key) {
      return map.get(key)?.clone();
    },
    async put(key, response) {
      map.set(key, response);
    },
    async delete(key) {
      return map.delete(key);
    },
  });
  return { map, edge };
}

test('UTC snapshot admission is atomic across clients, rolls over and keeps R2 separate', async (t) => {
  const { DB, sqlite } = database(t);
  const env = { DB, API_SNAPSHOT_DAILY_LIMIT: '3' };
  const contend = async () =>
    (await Promise.all(Array.from({ length: 12 }, () => reserveSnapshot({ ...env })))).filter(Boolean).length;
  assert.equal(await contend(), 3);
  assert.equal(await contend(), 0);
  assert.equal(await reserveSnapshot({ ...env, API_STORAGE: 'r2' }), true);
  sqlite.exec('UPDATE api_cache_budget SET day=day-1');
  assert.equal(await contend(), 3);
  sqlite.exec('UPDATE api_cache_budget SET day=day+1');
  assert.equal(await contend(), 0);
  for (const limit of ['0', '-1', 'bad', '1e6']) {
    assert.equal(await reserveSnapshot({ DB, API_SNAPSHOT_DAILY_LIMIT: limit }), false);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM api_cache_budget').get()?.n, 2);
});

test('over-budget public responses still warm the edge, honor CORS and enforce fresh withdrawals', async (t) => {
  const { DB, sqlite } = database(t);
  const { edge, map } = setup();
  let calls = 0;
  const env: ApiEnv = {
    DB,
    edge,
    API_SNAPSHOT_DAILY_LIMIT: '0',
    ALLOWED_ORIGINS: 'https://a.test,https://b.test',
    request: mock(() => {
      calls++;
      return Response.json({ body: art(92510) });
    }),
  };
  const get = (origin: string) =>
    api(
      local('/v1/illust/detail?id=92510', {
        headers: { origin, cookie: 'secret=1', authorization: 'private' },
      }),
      env,
    );
  const first = await get('https://a.test');
  assert.equal(first.headers.get('x-pixiviz-cache'), 'budget');
  assert.equal(map.size, 1);
  assert.doesNotMatch([...map.keys()][0], /secret|private|92510|a\.test/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM api_snapshots').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM art_cards').get()?.n, 0);
  const warm = await get('https://b.test');
  assert.equal(warm.headers.get('x-pixiviz-edge'), 'hit');
  assert.equal(warm.headers.get('access-control-allow-origin'), 'https://b.test');
  assert.equal((await get('https://unknown.test')).status, 403);
  await withdraw(DB, [92510]);
  assert.equal((await get('https://a.test')).status, 403);
  assert.equal(calls, 1);
});

test('edge canonicalizes query params, isolates policy and catalog entries, and skips search, local-only and failure responses', async (t) => {
  const { DB } = database(t);
  const { edge, map } = setup();
  let calls = 0;
  let partial = false;
  const env: ApiEnv = {
    DB,
    edge,
    publicSource: {
      origin: 'https://node.test',
      async read(q) {
        calls++;
        if (q.mode === 'week') throw Error('offline');
        return {
          source: 'node',
          localReviewOnly: partial,
          data: { illusts: Array.from({ length: 16 }, (_, i) => art(92520 + i)), has_more: false },
        };
      },
    },
  };
  const request = (path: string) => api(local('/v1/' + path), env);
  for (const path of ['illust/search?word=water', 'illust/search?word=R18', 'illust/rank?mode=week', 'ping'])
    await request(path);
  assert.equal(map.size, 0);
  partial = true;
  assert.equal((await request('illust/rank')).headers.get('x-pixiviz-review'), 'local-only');
  assert.equal(map.size, 0);
  partial = false;
  await request('illust/rank');
  const before = calls;
  assert.equal((await request('illust/rank?page=1&mode=day')).headers.get('x-pixiviz-edge'), 'hit');
  assert.equal(calls, before);
  const related = 'illust/related?id=92520&local=1';
  assert.equal((await request(related)).headers.get('x-pixiviz-source'), 'catalog');
  await withdraw(DB, [92521]);
  const result = await (await request(related)).json();
  assert.equal(result.local_only, true);
  assert.ok(!result.illusts.some((item: { id: number }) => item.id === 92521));
  assert.equal((await request('illust/related?id=92520')).headers.get('x-pixiviz-source'), 'node');
  env.PUBLIC_NODE_REVISION = 'new';
  assert.equal((await request('illust/rank')).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal(calls, before + 2);
});

test('R2 writes stop at the budget and a failed reservation does not break a live read', async (t) => {
  const { DB, sqlite } = database(t);
  let writes = 0;
  const env: ApiEnv = {
    DB,
    API_STORAGE: 'r2',
    API_SNAPSHOT_DAILY_LIMIT: '1',
    ARCHIVE: {
      async get() {
        return null;
      },
      async put() {
        writes++;
      },
      async delete() {},
    },
    request: mock((url) => Response.json({ body: art(Number(url.pathname.split('/').at(-1))) })),
  };
  const read = (id: number) => api(local('/v1/illust/detail?id=' + id), env);
  assert.equal((await read(92601)).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal((await read(92602)).headers.get('x-pixiviz-cache'), 'budget');
  sqlite.exec('DROP TABLE api_cache_budget');
  const live = await read(92603);
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('x-pixiviz-cache'), 'write-failed');
  assert.match(live.headers.get('cache-control')!, /no-store/);
  assert.equal(writes, 1);
});

test('traffic model charges Worker invocations on hits, caps durable fills and accounts for capacity', () => {
  const warm = forecast(traffic);
  const cold = forecast({ ...traffic, 'edge-hit': 0, 'image-hit': 0 });
  assert.equal(warm.snapshot_reads, 3000000);
  assert.equal(warm.preview_origin_requests, 10000000);
  assert.equal(warm.D1.total_USD, 48.2);
  assert.equal(warm.D1.D1_rows_written, 28742960);
  assert.equal(cold.D1.snapshot_writes, 3000000);
  assert.equal(cold.R2_plus_D1.snapshot_writes, 750000);
  assert.equal(cold.R2_plus_D1.storage_USD, 7.2);
  assert.equal(cold.workers_requests_USD, warm.workers_requests_USD);
  const full = forecast({ ...traffic, accounts: 6000, 'library-kib': 1750 });
  assert.equal(full.D1.single_D1_fits, false);
  assert.equal(full.R2_plus_D1.single_D1_fits, false);
  assert.throws(() => forecast({ ...traffic, 'edge-hit': 1.2 }));
});
