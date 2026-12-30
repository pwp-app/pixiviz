import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Miniflare, Response as EdgeResponse } from 'miniflare';
import { policyHash } from '../../core/safety/version';
import { art, master } from '../fixtures';
import { migrate, site, standalone } from './runtime';

const integrated = site();
const safe = 77001;
const hidden = 77002;
const rank = '/v1/illust/rank?mode=day';
const origin = 'https://pixiviz.test';

async function verifyMail(runtime: Miniflare, enabled: boolean) {
  const response = await runtime.dispatchFetch(origin + '/account/code', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-pixiviz': '1' },
    body: JSON.stringify({ email: 'worker-check@example.org' }),
  });
  assert.equal(response.status, enabled ? 200 : 503);
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  const data = (await response.json()) as { challenge?: string; error?: string };
  if (enabled) assert.ok(data.challenge);
  else assert.equal(data.error, 'mail_unavailable');
}

// cache.put runs under waitUntil, which can finish after dispatchFetch resolves.
// Observe the edge cache directly so that retrying cannot fill a missing entry.
async function checkPreviewCache(runtime: Miniflare, path: string) {
  const cache = (await runtime.getCaches()).default;
  const key = origin + path + '?policy=' + policyHash;
  for (let attempt = 0; attempt < 60; attempt++) {
    const hit = await cache.match(key);
    if (hit) {
      assert.equal(hit.headers.get('set-cookie'), null);
      assert.equal(await hit.text(), 'jpg');
      return;
    }
    await delay(50);
  }
  assert.fail('Worker did not populate caches.default');
}

for (const target of ['site', 'api', 'image'] as const) {
  test(target + ' production bundle in local workerd', { timeout: 60000 }, async (t) => {
    const temp = mkdtempSync(join(tmpdir(), 'pixiviz-worker-'));
    t.after(() => rmSync(temp, { force: true, recursive: true }));
    const config = target === 'site' ? integrated : standalone(target, temp, integrated.compatibilityDate);
    const env = config.env!;
    // No remote bindings, local credentials, or calls to providers. Simulate
    // every upstream outside workerd, leaving its actual fetch and storage APIs intact.
    for (const [key, value] of Object.entries(env)) {
      if (value.type === 'secret') delete env[key];
      else if (value.type === 'd1' || value.type === 'r2')
        env[key] = { type: value.type, name: 'local-' + key };
    }
    if (env.EMAIL) {
      env.AUTH_SECRET = { type: 'text', value: randomBytes(32).toString('base64') };
      env.EMAIL_FROM = { type: 'text', value: 'login@example.org' };
    }
    if (target !== 'image') {
      // The offline fixture implements the public provider and has no model credentials.
      if (env.PIXIV_MODE?.type === 'text' && env.PIXIV_MODE.value === 'app') env.PIXIV_MODE.value = 'web';
      env.DECISION_MODE = { type: 'text', value: 'off' };
      delete env.PUBLIC_DIRECTORY;
      delete env.JINDAN_MIRRORS;
    }
    const outbound: string[] = [];
    const recommendations = Promise.withResolvers<void>();
    const related = '/ajax/illust/' + safe + '/recommend/init';
    const runtime = new Miniflare({
      cf: false,
      enableDevRegistry: false,
      workers: [
        {
          config,
          dev: {
            outboundService: {
              type: 'fetcher',
              handler(request) {
                const url = new URL(request.url);
                const path = url.pathname;
                outbound.push(path);
                if (url.hostname === 'edge.example.org' && path === '/v1/illust/rank') {
                  // Gateways can return HTML with no CORS headers.
                  return new EdgeResponse('private rejection', { status: 403 });
                }
                if (url.hostname === 'www.pixiv.net' && path === '/ranking.php') {
                  return EdgeResponse.json({
                    date: '20261210',
                    contents: [art(safe, { height: 600 }), { ...art(hidden), x_restrict: 1 }],
                  });
                }
                if (url.hostname === 'www.pixiv.net' && path === related) {
                  return recommendations.promise.then(() =>
                    EdgeResponse.json({ body: { illusts: [art(78001, { height: 540 })] } }),
                  );
                }
                if (url.hostname === 'www.pixiv.net' && path.startsWith('/ajax/illust/')) {
                  const id = Number(path.split('/').pop());
                  return EdgeResponse.json({ body: { ...art(id), x_restrict: id === safe ? 0 : 1 } });
                }
                if (url.hostname === 'i.pximg.net' && path === master(safe)) {
                  return new EdgeResponse('jpg', {
                    headers: {
                      'content-length': '3',
                      'content-type': 'image/jpeg',
                      'set-cookie': 'ignore=value',
                    },
                  });
                }
                return new EdgeResponse(null, { status: 404 });
              },
            },
          },
        },
      ],
    });
    t.after(() => runtime.dispose());
    await runtime.ready;
    const get = async (path: string, status = 200) => {
      const response = await runtime.dispatchFetch(origin + path);
      assert.equal(response.status, status, path + ' returned ' + response.status);
      return response;
    };
    if (target === 'image') {
      await get('/v1/ping', 404);
      await get('/account/library', 404);
    } else {
      const db = await migrate(runtime, target === 'api');
      const ping = await get('/v1/ping');
      assert.deepEqual(await ping.json(), { pong: 1 });
      const store = env.API_STORAGE;
      assert.ok(store.type === 'text');
      const live = await get(rank);
      assert.equal(live.headers.get('x-pixiviz-cache'), store.value === 'off' ? 'off' : 'miss');
      const list = (await live.json()) as { illusts: { id: number }[] };
      assert.deepEqual(
        list.illusts.map((i) => i.id),
        [safe],
      );
      if (store.value !== 'off') {
        const result = await get(rank);
        assert.equal(result.headers.get('x-pixiviz-cache'), 'hit');
        assert.deepEqual(await result.json(), list);
        assert.equal(outbound.filter((path) => path === '/ranking.php').length, 1);
        const rows = await db.prepare('SELECT count(*) AS n FROM api_snapshots').first('n');
        assert.equal(rows, Number(store.value === 'd1'));
        if (store.value === 'r2') {
          const objects = await (await runtime.getR2Bucket('ARCHIVE')).list();
          assert.equal(objects.objects.length, 1);
          assert.match(objects.objects[0].key, /^public\/v3\/illust\/rank\//);
        }
        const indexed = await db.prepare('SELECT id FROM art_cards').first('id');
        assert.equal(
          indexed,
          env.RECOMMENDATIONS?.type === 'text' && env.RECOMMENDATIONS.value === 'off' ? null : safe,
        );
      }
      await get('/v1/illust/detail?id=' + hidden, 403);
      if (target === 'api') {
        await get('/image/health', 404);
        await get('/account/library', 404);
        await get('/admin', 404);
      } else {
        await db
          .prepare('INSERT INTO site_config(revision,payload) VALUES(?,?)')
          .bind(14, JSON.stringify({ settings: { registration: true } }))
          .run();
        const directory = (await (await get('/jdc')).json()) as { data: { revision: number } };
        assert.equal(directory.data.revision, 14);
        assert.deepEqual(await (await get('/announcements')).json(), { announcements: [] });
        await verifyMail(runtime, !!env.EMAIL);
        await get('/admin', 403);
        // Hold the upstream recommendation until the first page has arrived.
        // Rendering the ranking must not wait for or repeat that request.
        const fallback = setTimeout(() => recommendations.resolve(), 5000);
        try {
          const html = await (await get('/')).text();
          assert.ok(html.includes('湖上 ' + safe));
          assert.ok(!html.includes('湖上 ' + hidden));
          assert.ok(html.includes('精选作品'));
          assert.doesNotMatch(html, /<img\b[^>]*\sonerror=/i);
          assert.ok(!html.includes('湖上 78001'));
          assert.ok(outbound.includes(related));
        } finally {
          clearTimeout(fallback);
          recommendations.resolve();
        }
        if (store.value !== 'off') {
          // Check the finished waitUntil write before making a second request.
          const ready = async () =>
            store.value === 'r2'
              ? (await (await runtime.getR2Bucket('ARCHIVE')).list({ prefix: 'public/v3/illust/related/' }))
                  .objects.length
              : await db
                  .prepare(
                    "SELECT count(*) AS n FROM api_snapshots WHERE digest LIKE 'public/v3/illust/related/%'",
                  )
                  .first('n');
          for (let n = 0; n < 60 && !(await ready()); n++) await delay(50);
          assert.equal(await ready(), 1);
          const warm = await (await get('/')).text();
          assert.ok(warm.includes('湖上 78001'));
          assert.equal(outbound.filter((path) => path === related).length, 1);
        }
        await get('/manifest.webmanifest');
        const sw = await get('/service-worker.js');
        assert.match(sw.headers.get('content-type') ?? '', /javascript/);
        assert.ok((await sw.text()).length > 500);
        const edge = 'https://edge.example.org';
        await db
          .prepare('INSERT INTO site_config(revision,payload) VALUES(?,?)')
          .bind(15, JSON.stringify({ services: { images: [edge] } }))
          .run();
        const detail = await (await get('/pic/' + safe)).text();
        assert.match(detail, /property="og:image" content="https:\/\/edge\.example\.org\/image\//);
        await db
          .prepare('INSERT INTO site_config(revision,payload) VALUES(?,?)')
          .bind(16, JSON.stringify({ services: { api: [edge] } }))
          .run();
        const rejected = await (await get('/rank')).text();
        assert.ok(outbound.includes('/v1/illust/rank'));
        assert.doesNotMatch(rejected, /private rejection|湖上 77001/);
        assert.ok(rejected.includes('暂时无法展示'));
      }
    }
    if (target !== 'api') {
      await get('/image/health');
      await get('/image' + master(hidden), 403);
      assert.ok(!outbound.includes(master(hidden)));
      const preview = '/image' + master(safe);
      const image = await get(preview);
      assert.equal(image.headers.get('set-cookie'), null);
      assert.equal(await image.text(), 'jpg');
      await checkPreviewCache(runtime, preview);
      assert.equal(await (await get(preview)).text(), 'jpg');
      assert.equal(outbound.filter((path) => path === master(safe)).length, 1);
    }
  });
}

test('integrated Worker isolates expired credentials and respects a shared app quota', async (t) => {
  const config = site();
  const first = randomBytes(16).toString('hex');
  const second = randomBytes(16).toString('hex');
  config.env = {
    ASSETS: config.env!.ASSETS,
    DB: { type: 'd1', name: 'local-pool' },
    API_STORAGE: { type: 'text', value: 'off' },
    PIXIV_MODE: { type: 'text', value: 'app' },
    DECISION_MODE: { type: 'text', value: 'off' },
    PIXIV_TOKEN_POOL: {
      type: 'text',
      value: JSON.stringify([
        { id: 'old', accessToken: first },
        { id: 'ready', accessToken: second },
      ]),
    },
  };
  const attempts: string[] = [];
  const runtime = new Miniflare({
    cf: false,
    enableDevRegistry: false,
    workers: [
      {
        config,
        dev: {
          outboundService: {
            type: 'fetcher',
            handler(request) {
              const url = new URL(request.url);
              assert.equal(url.origin, 'https://app-api.pixiv.net');
              const credential = request.headers.get('authorization');
              if (credential === 'Bearer ' + first) {
                attempts.push('expired');
                return new EdgeResponse(null, { status: 401 });
              }
              assert.ok(credential === 'Bearer ' + second);
              attempts.push(url.pathname);
              if (url.pathname === '/v2/search/autocomplete') {
                return EdgeResponse.json({
                  tags: [{ name: '湖' }, { name: 'hidden', translated_name: 'R18' }],
                });
              }
              return new EdgeResponse(null, { status: 429, headers: { 'retry-after': '7200' } });
            },
          },
        },
      },
    ],
  });
  t.after(() => runtime.dispose());
  await runtime.ready;
  await migrate(runtime, false);
  const result = await runtime.dispatchFetch(origin + '/v1/search/suggestions?keyword=lake');
  assert.equal(result.headers.get('x-pixiviz-source'), 'app');
  assert.deepEqual(await result.json(), ['湖']);
  for (const mode of ['day', 'week']) {
    const res = await runtime.dispatchFetch(origin + '/v1/illust/rank?mode=' + mode);
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 7100);
    assert.deepEqual(await res.json(), { error: 'rate_limited' });
  }
  assert.deepEqual(attempts, ['expired', '/v2/search/autocomplete', '/v1/illust/ranking']);
});

test('integrated Worker rechecks public node data and forwards only directory-approved requests', async (t) => {
  const edge = 'https://edge.example.org';
  const preview = '/image' + master(safe);
  const config = site();
  config.env = {
    ASSETS: config.env!.ASSETS,
    DB: { type: 'd1', name: 'local-public-node' },
    API_STORAGE: { type: 'text', value: 'd1' },
    DECISION_MODE: { type: 'text', value: 'off' },
    PUBLIC_NODE: { type: 'text', value: edge },
  };
  const outbound: URL[] = [];
  const leaked: string[] = [];
  const headers = {
    authorization: 'Bearer private-marker',
    cookie: 'session=private-marker',
    'user-agent': 'private-marker',
    'x-pixiviz': 'private-marker',
    referer: origin + '/history?private-marker',
  };
  const runtime = new Miniflare({
    cf: false,
    enableDevRegistry: false,
    workers: [
      {
        config,
        dev: {
          outboundService: {
            type: 'fetcher',
            handler(request) {
              const url = new URL(request.url);
              outbound.push(url);
              request.headers.forEach((value, name) => {
                if (
                  ['cookie', 'authorization', 'x-pixiviz'].includes(name) ||
                  value.includes('private-marker')
                )
                  leaked.push(name);
              });
              if (request.method !== 'GET') return new EdgeResponse(null, { status: 405 });
              if (url.origin === edge) {
                if (request.headers.get('origin') !== origin) return new EdgeResponse(null, { status: 403 });
                if (!request.headers.get('user-agent')?.startsWith('Pixiviz/'))
                  return new EdgeResponse('unidentified client', { status: 403 });
                const cors = { 'access-control-allow-origin': origin };
                if (url.pathname === '/v1/illust/rank') {
                  if (url.searchParams.get('mode') === 'week')
                    return new EdgeResponse('<h1>private rejection</h1>', {
                      status: 403,
                      headers: { 'content-type': 'text/html' },
                    });
                  return EdgeResponse.json(
                    {
                      illusts: [
                        { ...art(safe), privateField: 'untrusted' },
                        { ...art(hidden), x_restrict: 1 },
                        art(hidden + 1, { tags: [{ name: 'R18' }] }),
                      ],
                      has_more: false,
                    },
                    { headers: cors },
                  );
                }
                if (url.pathname === '/v1/illust/detail' && url.searchParams.get('id') === String(safe))
                  return EdgeResponse.json({ illust: art(safe) }, { headers: cors });
                if (url.pathname === preview)
                  return new EdgeResponse('jpg', {
                    headers: {
                      'content-type': 'image/jpeg',
                      'content-length': '3',
                      'set-cookie': 'ignore=value',
                    },
                  });
              }
              if (url.origin === 'https://www.pixiv.net' && url.pathname === '/ranking.php')
                return EdgeResponse.json({ date: '20261210', contents: [art(78001)] });
              return new EdgeResponse(null, { status: 404 });
            },
          },
        },
      },
    ],
  });
  t.after(() => runtime.dispose());
  await runtime.ready;
  const db = await migrate(runtime, false);
  const publish = (revision: number, nodes: string[]) =>
    db
      .prepare('INSERT INTO site_config(revision,payload) VALUES(?,?)')
      .bind(revision, JSON.stringify({ services: { api: nodes, images: nodes } }))
      .run();
  const get = (path: string) => runtime.dispatchFetch(origin + path, { headers });
  const targets = () => outbound.splice(0).map((url) => url.origin + url.pathname);
  await publish(1, [edge]);

  const detailPage = await get('/pic/' + safe);
  assert.equal(detailPage.status, 200);
  assert.ok((await detailPage.text()).includes('湖上 ' + safe));
  assert.deepEqual(targets(), [edge + '/v1/illust/detail']);

  const live = await get(rank);
  assert.equal(live.status, 200);
  const list = (await live.json()) as { illusts: { id: number }[] };
  assert.deepEqual(
    list.illusts.map((item) => item.id),
    [safe],
  );
  assert.doesNotMatch(JSON.stringify(list), /untrusted|privateField/);
  assert.equal(outbound[0].searchParams.get('mode'), 'day');
  assert.deepEqual(targets(), [edge + '/v1/illust/rank']);
  const warm = await get(rank);
  assert.equal(warm.headers.get('x-pixiviz-cache'), 'hit');
  assert.deepEqual(await warm.json(), list);
  assert.deepEqual(targets(), []);

  const denied = await get('/v1/illust/rank?mode=week');
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /private rejection/);
  assert.deepEqual(targets(), [edge + '/v1/illust/rank']);
  const blocked = await get('/v1/illust/search?word=R18');
  assert.equal(blocked.status, 403);
  assert.equal(((await blocked.json()) as { error: string }).error, 'filtered');
  assert.deepEqual(targets(), []);

  const image = await get(preview);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('set-cookie'), null);
  assert.equal(await image.text(), 'jpg');
  // A fresh, locally reviewed card can authorize this exact preview without another detail read.
  const calls = targets();
  assert.deepEqual(
    calls,
    calls.length === 1 ? [edge + preview] : [edge + '/v1/illust/detail', edge + preview],
  );

  // Removing the directory grant leaves the site's existing provider in charge.
  await publish(2, []);
  const direct = await get('/v1/illust/rank?mode=month');
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get('x-pixiviz-source'), 'web');
  assert.deepEqual(targets(), ['https://www.pixiv.net/ranking.php']);
  assert.deepEqual(leaked, []);
});
