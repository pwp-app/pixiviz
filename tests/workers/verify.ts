import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { setTimeout as delay } from 'node:timers/promises';
import { Miniflare, Response as EdgeResponse } from 'miniflare';
import { activePolicy, cacheKey } from '../../core/pixiv/api';
import { parseQuery } from '../../core/pixiv/query';
import { policyHash } from '../../core/safety/version';
import { art, master } from '../fixtures';
import { migrate, site, standalone } from './runtime';
import { publicDirectory } from '../../src/lib/directory';

const integrated = site();
const icon = readFileSync('static/icons/android-chrome-192x192.png');
const jpeg = await sharp(icon).jpeg({ quality: 97, progressive: true }).toBuffer();
const safe = 77001;
const jpegPath = '/c/480x960' + master(safe);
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
async function cachedResponse(runtime: Miniflare, key: string) {
  const cache = (await runtime.getCaches()).default;
  for (let attempt = 0; attempt < 60; attempt++) {
    const hit = await cache.match(key);
    if (hit) {
      assert.equal(hit.headers.get('set-cookie'), null);
      assert.equal(hit.headers.get('access-control-allow-origin'), null);
      return hit;
    }
    await delay(50);
  }
  assert.fail('Worker did not populate caches.default');
}

const sponsor = 'https://sponsor.example.org';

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
    if (target === 'site') env.SPONSOR_API = { type: 'text', value: sponsor };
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
      if (target === 'site')
        env.JINDAN_RECOVERY_MIRROR = { type: 'text', value: 'https://standby.example.org' };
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
                if (url.origin === sponsor && path === '/current') {
                  return EdgeResponse.json({
                    success: true,
                    data: {
                      sponsors: {
                        current: [
                          { name: 'hidden@example.org', current_plan_price: 12, private: 'never-cache' },
                        ],
                      },
                    },
                  });
                }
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
                if (url.hostname === 'www.pixiv.net' && path.startsWith('/ajax/user/' + art(safe).user.id)) {
                  if (path.endsWith('/profile/all'))
                    return EdgeResponse.json({ body: { illusts: { [safe]: null } } });
                  if (path.endsWith('/profile/illusts'))
                    return EdgeResponse.json({ body: { works: { [safe]: art(safe) } } });
                  return EdgeResponse.json({ body: art(safe).user });
                }
                if (url.hostname === 'www.pixiv.net' && path.startsWith('/ajax/illust/')) {
                  const id = Number(path.split('/').pop());
                  return EdgeResponse.json({
                    body: { ...art(id), x_restrict: id === safe || id === 77005 ? 0 : 1 },
                  });
                }
                if (url.hostname === 'i.pximg.net' && path === master(safe).replace('.jpg', '.png')) {
                  return new EdgeResponse(icon, {
                    headers: { 'content-length': String(icon.length), 'content-type': 'image/png' },
                  });
                }
                if (url.hostname === 'i.pximg.net' && path === jpegPath) {
                  return new EdgeResponse(jpeg, {
                    headers: { 'content-length': String(jpeg.length), 'content-type': 'image/jpeg' },
                  });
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
        const key = cacheKey(parseQuery(new URL(rank, origin)), activePolicy({ PIXIV_MODE: 'web' }).policy);
        const url = origin + '/_pixiviz/cache/1/' + store.value + '/' + key;
        const saved = await cachedResponse(runtime, url);
        await saved.body?.cancel();
        const result = await get(rank + '&page=1');
        assert.equal(result.headers.get('x-pixiviz-edge'), 'hit');
        assert.equal(result.headers.get('x-pixiviz-cache'), 'hit');
        assert.deepEqual(await result.json(), list);
        assert.equal(outbound.filter((path) => path === '/ranking.php').length, 1);
        const rows = await db.prepare('SELECT count(*) AS n FROM api_snapshots').first('n');
        assert.equal(rows, Number(store.value === 'd1'));
        const used = await db
          .prepare('SELECT used FROM api_cache_budget WHERE kind=?')
          .bind(store.value === 'd1' ? 1 : 2)
          .first('used');
        assert.equal(used, 1, 'Only the cache fill should reserve a write');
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
        if (store.value !== 'off') {
          await db.prepare('INSERT INTO art_withdrawals(id,checked) VALUES (?,unixepoch())').bind(safe).run();
          const filtered = await get(rank);
          assert.equal(filtered.headers.get('x-pixiviz-edge'), 'hit');
          assert.deepEqual(((await filtered.json()) as { illusts: unknown[] }).illusts, []);
        }
        await get('/image/health', 404);
        await get('/account/library', 404);
        await get('/admin', 404);
      } else {
        await db
          .prepare('INSERT INTO site_config(revision,payload) VALUES(?,?)')
          .bind(14, JSON.stringify({ settings: { registration: true, sponsor: true, antiShare: true } }))
          .run();
        const directory = (await (await get('/jdc')).json()) as { data: { revision: number } };
        assert.equal(directory.data.revision, 14);
        const restricted = await runtime.dispatchFetch(origin + '/rank', {
          headers: { 'user-agent': 'MicroMessenger' },
          redirect: 'manual',
        });
        assert.equal(restricted.status, 307);
        assert.equal(new URL(restricted.headers.get('location')!, origin).pathname, '/anti-share');
        const shell = await get('/shell');
        assert.equal(shell.headers.get('cache-control'), 'no-store');
        const info = JSON.parse(shell.headers.get('x-pixiviz-shell')!);
        assert.equal(info.revision, 14);
        assert.deepEqual(info.endpoints, ['/jdc']);
        assert.equal(info.recoveryEndpoint, 'https://standby.example.org/jdc');
        assert.doesNotMatch(await shell.text(), /node_ids|data-sveltekit-fetched|<main/);
        assert.deepEqual(await (await get('/announcements')).json(), { announcements: [] });
        const base = origin + '/_pixiviz/cache/1/';
        await cachedResponse(
          runtime,
          base +
            'directory/' +
            (env.SEARCH_DISABLED?.type === 'text' && env.SEARCH_DISABLED.value === '1'
              ? 'limited'
              : 'default'),
        );
        await cachedResponse(runtime, base + 'announcements');
        const page = await (await get('/sponsor')).text();
        assert.match(page, /匿名发电员/);
        const digest = createHash('sha256')
          .update(JSON.stringify([sponsor, policyHash, false]))
          .digest('hex');
        const projection = await (await cachedResponse(runtime, base + 'sponsors/' + digest)).text();
        assert.match(projection, /匿名发电员/);
        assert.doesNotMatch(projection, /hidden@example|never-cache/);
        assert.match(await (await get('/sponsor')).text(), /匿名发电员/);
        assert.equal(outbound.filter((path) => path === '/current').length, 1);
        await verifyMail(runtime, !!env.EMAIL);
        await get('/admin', 403);
        // Hold the upstream recommendation until the first page has arrived.
        // Rendering the ranking must not wait for or repeat that request.
        const recommendationTimeout = setTimeout(() => recommendations.resolve(), 5000);
        try {
          const html = await (await get('/')).text();
          assert.ok(html.includes('湖上 ' + safe));
          assert.ok(!html.includes('湖上 ' + hidden));
          assert.ok(html.includes('精选作品'));
          assert.doesNotMatch(html, /<img\b[^>]*\sonerror=/i);
          assert.ok(!html.includes('湖上 78001'));
          assert.ok(outbound.includes(related));
        } finally {
          clearTimeout(recommendationTimeout);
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
        assert.equal(
          detail.match(/property="og:image" content="([^"]+)"/)?.[1],
          (env.SITE_ORIGIN?.type === 'text' ? env.SITE_ORIGIN.value : origin) + '/og/pic/' + safe + '.png',
        );
        assert.match(detail, /property="og:image" content="https:\/\/edge\.example\.org\/image\//);
        const card = async (name: string) => {
          const response = await get('/og/' + name + '.png');
          assert.equal(response.headers.get('content-type'), 'image/png');
          assert.equal(response.headers.get('set-cookie'), null);
          if (name.includes('/')) assert.equal(response.headers.get('cache-control'), 'no-store');
          const bytes = Buffer.from(await response.arrayBuffer());
          const { width, height, format } = await sharp(bytes).metadata();
          assert.deepEqual([width, height, format], [1200, 630, 'png']);
          return bytes;
        };
        await get('/boot', 403);
        assert.equal(
          (await runtime.dispatchFetch(origin + '/boot', { headers: { 'x-pixiviz': '1' } })).status,
          200,
        );
        const artwork = await card('pic/' + safe);
        assert.ok(outbound.includes(jpegPath));
        assert.ok((await card('pic/' + safe)).equals(artwork));
        const fallback = await card('artwork');
        assert.ok(!artwork.equals(fallback));
        const temporary = 77005;
        assert.ok(!(await card('pic/' + temporary)).equals(fallback));
        await db
          .prepare('INSERT INTO art_withdrawals(id,checked) VALUES (?,unixepoch())')
          .bind(temporary)
          .run();
        assert.ok((await card('pic/' + temporary)).equals(fallback));
        const home = await card('home/day/' + safe);
        const artist = await card('artist/' + art(safe).user.id);
        assert.ok(!home.equals(artwork));
        assert.ok(!artist.equals(artwork));
        assert.ok(!artist.equals(await card('profile')));
        assert.ok((await card('pic/' + hidden)).equals(fallback));
        assert.ok(!outbound.includes('/c/480x960' + master(hidden)));
        const day = await card('rank/day/2025-05-17');
        assert.ok(!day.equals(await card('rank/day/2025-05-18')));
        assert.ok(!day.equals(await card('rank/week/2025-05-17')));
        for (const path of [
          'search/lake.png',
          'pic/0.png',
          'rank/day/2025-02-31.png',
          'privacy.png?title=unsafe',
        ])
          await get('/og/' + path, 404);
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
      const policy = target === 'site' ? activePolicy({ PIXIV_MODE: 'web' }).policy : policyHash;
      const cached = await cachedResponse(runtime, origin + preview + '?' + new URLSearchParams({ policy }));
      assert.equal(await cached.text(), 'jpg');
      assert.equal(await (await get(preview)).text(), 'jpg');
      assert.equal(outbound.filter((path) => path === master(safe)).length, 1);
      for (const [path, source, mime] of [
        [master(safe).replace('.jpg', '.png'), icon, 'png'],
        [jpegPath, jpeg, 'jpeg'],
      ] as const) {
        for (const codec of ['webp', 'avif', mime]) {
          const response = await runtime.dispatchFetch(origin + '/image' + path, {
            headers: { accept: 'image/' + codec },
          });
          assert.equal(response.headers.get('content-type'), 'image/' + mime);
          assert.doesNotMatch(response.headers.get('vary') || '', /Accept/i);
          assert.match(response.headers.get('cache-control') || '', /no-transform/);
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), source);
          if (codec === 'webp') {
            // Wait for this request's background cache fill before checking another Accept.
            const url = origin + '/image' + path + '?' + new URLSearchParams({ policy });
            const cached = await cachedResponse(runtime, url);
            assert.deepEqual(Buffer.from(await cached.arrayBuffer()), source);
          }
        }
        assert.equal(outbound.filter((p) => p === path).length, 1);
        assert.ok(!outbound.some((p) => p.includes('/cdn-cgi/') || p.endsWith('.wasm')));
      }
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
                if (url.pathname === preview && request.headers.get('accept') === '*/*')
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
  assert.equal(detailPage.headers.get('x-robots-tag'), 'noindex');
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
  assert.equal(blocked.headers.get('x-robots-tag'), 'noindex');
  assert.equal(blocked.headers.get('cache-control'), 'private, no-store');
  assert.equal(((await blocked.json()) as { error: string }).error, 'filtered');
  assert.deepEqual(targets(), []);

  const image = await runtime.dispatchFetch(origin + preview, {
    headers: { ...headers, accept: 'image/avif,image/webp' },
  });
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

test('archive uses local D1, R2 and the pinned node through the site even for automatic SSR', async (t) => {
  const edge = 'https://edge.example.org';
  const config = site();
  config.env = {
    ASSETS: config.env!.ASSETS,
    DB: { type: 'd1', name: 'archive-test' },
    ARTWORKS: { type: 'r2', name: 'private-artworks' },
    API_STORAGE: { type: 'text', value: 'd1' },
    DECISION_MODE: { type: 'text', value: 'off' },
    PUBLIC_NODE: { type: 'text', value: edge },
  };
  let offline = false;
  const calls: string[] = [];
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
              calls.push(url.pathname);
              if (offline || url.origin !== edge) return new EdgeResponse(null, { status: 502 });
              const headers = { 'access-control-allow-origin': origin };
              if (url.pathname === '/v1/illust/rank')
                return EdgeResponse.json(
                  {
                    illusts: Array.from({ length: 25 }, (_, i) => art(38100 + i, { rank: i + 1 })),
                    date: '2026-12-21',
                    has_more: true,
                  },
                  { headers },
                );
              if (url.pathname === '/v1/illust/detail')
                return EdgeResponse.json({ illust: art(38100, { caption: 'promoted' }) }, { headers });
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
  await db
    .prepare('INSERT INTO site_config(revision,payload) VALUES(1,?)')
    .bind(JSON.stringify({ services: { api: [edge] } }))
    .run();
  const get = (path: string) => runtime.dispatchFetch(origin + path);
  const expectCount = async (table: string, count: number) => {
    const stmt = db.prepare('SELECT count(*) AS n FROM ' + table);
    for (let n = 0; n < 80; n++) {
      if ((await stmt.first('n')) === count) return;
      await delay(25);
    }
    assert.fail(table + ' did not reach ' + count);
  };
  const html = await (await get('/rank')).text();
  assert.ok(html.includes('湖上 38100'));
  await expectCount('artwork_index', 25);
  await expectCount('artwork_feeds', 1);
  assert.deepEqual(calls, ['/v1/illust/rank']);
  const bucket = await runtime.getR2Bucket('ARTWORKS');
  assert.equal((await bucket.list({ prefix: 'works/v1/' })).objects.length, 1);
  assert.equal(await db.prepare('SELECT refs FROM artwork_packs').first('refs'), 25);
  const one = '/v1/illust/detail?id=38100';
  await (await get(one)).body?.cancel();
  await expectCount('artwork_pending', 1);
  await db.prepare('UPDATE artwork_state SET next_check=unixepoch()-1').run();
  await (await get('/v1/illust/rank?mode=week')).body?.cancel();
  await expectCount('artwork_pending', 0);
  assert.equal((await bucket.list()).objects.length, 2);
  assert.equal(await db.prepare('SELECT refs FROM artwork_packs ORDER BY id LIMIT 1').first('refs'), 24);
  offline = true;
  await db.prepare('DELETE FROM api_snapshots').run();
  await db.prepare('DELETE FROM art_cards').run();
  const cache = (await runtime.getCaches()).default;
  const policy = activePolicy({ publicSource: { origin: edge, read: async () => assert.fail() } }).policy;
  const key = cacheKey(parseQuery(new URL(rank, origin)), policy);
  await cache.delete(origin + '/_pixiviz/cache/1/d1/' + key);
  const fallback = await get(rank);
  assert.equal(fallback.headers.get('x-pixiviz-cache'), 'stale');
  assert.equal(fallback.headers.get('x-pixiviz-source'), 'archive');
  const data = (await fallback.json()) as { illusts: { id: number; caption: string }[] };
  assert.equal(data.illusts.length, 25);
  assert.equal(data.illusts[0].caption, 'promoted');
  assert.equal(data.illusts[0].id, 38100);
  const stalePage = await (await get('/rank')).text();
  assert.ok(stalePage.includes('本地备选'));
  assert.match(stalePage, /x-pixiviz-cache.{1,12}stale/);
  await db.prepare('INSERT INTO art_withdrawals(id,checked) VALUES(38100,unixepoch())').run();
  const reduced = (await (await get(rank)).json()) as { illusts: { id: number }[] };
  assert.equal(reduced.illusts.length, 24);
  assert.equal(reduced.illusts[0].id, 38101);
});

test('JinDan mirrors only valid snapshots and immutable code in local workerd', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'pixiviz-jindan-'));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const config = standalone('jindan', temp, integrated.compatibilityDate);
  let source = publicDirectory({ services: { assets: ['https://mirror.example.org'] } }, 3);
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
              assert.equal(request.url, 'https://gallery.example.org/jdc');
              return EdgeResponse.json({ code: 0, data: source });
            },
          },
        },
      },
    ],
  });
  t.after(() => runtime.dispose());
  const bucket = await runtime.getR2Bucket('DIRECTORIES');
  const worker = await runtime.getWorker();
  const get = (path: string) => runtime.dispatchFetch(origin + path);
  assert.equal((await get('/jdc')).status, 503);
  assert.equal((await worker.scheduled()).outcome, 'ok');
  const directory = await get('/jdc');
  assert.equal(directory.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await directory.json(), { code: 0, data: source });
  const first = source;
  source = { ...first, expiresAt: first.expiresAt - 1000 };
  assert.equal((await worker.scheduled()).outcome, 'ok');
  assert.deepEqual(await (await get('/jdc')).json(), { code: 0, data: first });
  source = publicDirectory({}, 4);
  assert.equal((await worker.scheduled()).outcome, 'ok');
  assert.deepEqual(await (await get('/jdc')).json(), { code: 0, data: source });
  await bucket.put('directory.json', JSON.stringify({ code: 0, data: { ...source, expiresAt: 1 } }));
  assert.equal((await get('/jdc')).status, 503);
  await bucket.put('directory.json', JSON.stringify({ code: 0, data: { ...source, app: 'other' } }));
  assert.equal((await get('/jdc')).status, 503);
  assert.equal((await get('/directory.json')).status, 404);
  assert.equal((await runtime.dispatchFetch(origin + '/jdc', { method: 'POST' })).status, 405);
  for (const [ext, mime] of [
    ['js', 'application/javascript'],
    ['css', 'text/css'],
  ]) {
    const path = '_app/immutable/entry/start.test.' + ext;
    await bucket.put(path, 'test');
    const result = await get('/' + path);
    assert.equal(result.headers.get('content-type'), mime);
    assert.equal(result.headers.get('access-control-allow-origin'), '*');
    assert.equal(await result.text(), 'test');
  }
  for (const path of [
    'secret.js',
    'immutable.json',
    '_app/immutable/entry/start.test.js.map',
    'account/library',
  ]) {
    await bucket.put(path, 'private');
    assert.equal((await get('/' + path)).status, 404);
  }
  const activeJs = '_app/immutable/entry/active.release.js';
  const obsoleteJs = '_app/immutable/entry/obsolete.release.js';
  await bucket.put(activeJs, 'export default 1;');
  await bucket.put(obsoleteJs, 'export default 0;');
  // Without a valid immutable.json manifest, scheduled runs must never delete assets.
  assert.equal(
    (await worker.scheduled({ scheduledTime: new Date(Date.now() + 30 * 86_400_000) })).outcome,
    'ok',
  );
  assert.equal((await get('/' + obsoleteJs)).status, 200);
  await bucket.put(
    'immutable.json',
    JSON.stringify({ version: 'test-v2', uploadedAt: Date.now(), files: [activeJs] }),
  );
  assert.equal((await get('/immutable.json')).status, 404);
  // Within the 7-day SW upgrade grace period, superseded files stay available.
  assert.equal(
    (await worker.scheduled({ scheduledTime: new Date(Date.now() + 2 * 86_400_000) })).outcome,
    'ok',
  );
  assert.equal((await get('/' + activeJs)).status, 200);
  assert.equal((await get('/' + obsoleteJs)).status, 200);
  // Past the retention window, superseded _app/immutable/ files are garbage-collected
  // while active files and directory.json remain intact.
  assert.equal(
    (await worker.scheduled({ scheduledTime: new Date(Date.now() + 8 * 86_400_000) })).outcome,
    'ok',
  );
  assert.equal((await get('/' + activeJs)).status, 200);
  assert.equal((await get('/' + obsoleteJs)).status, 404);
  assert.equal((await get('/_app/immutable/entry/start.test.js')).status, 404);
  assert.equal((await get('/_app/immutable/entry/start.test.css')).status, 404);
  assert.equal((await get('/jdc')).status, 200);
  for (const ua of ['Go-http-client/1.1', 'python-requests/2.32.0', 'Java/21', 'sqlmap/1.8']) {
    assert.equal(
      (await runtime.dispatchFetch(origin + '/jdc', { headers: { 'user-agent': ua } })).status,
      403,
    );
  }
  assert.equal((await get('/.env')).status, 403);
});

test('workerd enforces ALLOWED_ORIGINS, Fetch Metadata, NODE_AUTH_SECRET and PROBE_KEY while keeping SSR intact', async (t) => {
  const edge = 'https://edge.example.org';
  const nodeSecret = randomBytes(24).toString('hex');
  const probeKey = randomBytes(24).toString('hex');
  const config = site();
  config.env = {
    ASSETS: config.env!.ASSETS,
    DB: { type: 'd1', name: 'guard-workerd' },
    API_STORAGE: { type: 'text', value: 'd1' },
    DECISION_MODE: { type: 'text', value: 'off' },
    ALLOWED_ORIGINS: { type: 'text', value: origin },
    PUBLIC_NODE: { type: 'text', value: edge },
    NODE_AUTH_SECRET: { type: 'text', value: nodeSecret },
    PROBE_KEY: { type: 'text', value: probeKey },
  };
  const signedNodeCalls: string[] = [];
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
              if (url.origin === edge) {
                const sig = request.headers.get('x-pixiviz-node-auth');
                if (!sig || !/^\d{13}\.[a-f0-9]{64}$/.test(sig)) {
                  return new EdgeResponse(null, { status: 403 });
                }
                signedNodeCalls.push(url.pathname);
                return EdgeResponse.json(
                  { illusts: [art(safe)], has_more: false },
                  { headers: { 'access-control-allow-origin': origin } },
                );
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
  const db = await migrate(runtime, false);
  await db
    .prepare('INSERT INTO site_config(revision,payload) VALUES(1,?)')
    .bind(JSON.stringify({ services: { api: [edge] } }))
    .run();

  // Upfront pre-filter drops obvious scrapers and scanner probes before SvelteKit SSR or node calls.
  for (const [path, headers] of [
    ['/.env', {}],
    ['/wp-login.php', {}],
    ['/actuator/env', {}],
    ['/rank', { 'user-agent': 'Java/17.0.2' }],
    ['/rank', { 'user-agent': 'Go-http-client/1.1' }],
    ['/rank', { 'user-agent': 'python-requests/2.32.0' }],
    ['/rank', { 'user-agent': 'Mozilla/5.0 (compatible; Nuclei)' }],
    ['/v1/ping', { 'user-agent': 'Go-http-client/2.0' }],
  ] as [string, Record<string, string>][]) {
    const blocked = await runtime.dispatchFetch(origin + path, { headers });
    assert.equal(blocked.status, 403, path);
    assert.doesNotMatch(await blocked.text(), /<!doctype html>|<main/i);
  }

  // Bare headless API and image scrapes without Origin or same-origin Fetch Metadata fail closed.
  assert.equal((await runtime.dispatchFetch(origin + rank)).status, 403);
  assert.equal((await runtime.dispatchFetch(origin + '/image' + master(safe))).status, 403);

  // SSR page load still works end-to-end and signs its outbound node fetch with NODE_AUTH_SECRET.
  const page = await runtime.dispatchFetch(origin + '/rank');
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('湖上 ' + safe));
  assert.deepEqual(signedNodeCalls, ['/v1/illust/rank']);

  // Same-origin browser fetch and operator probe key both succeed.
  assert.equal(
    (
      await runtime.dispatchFetch(origin + rank, {
        headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'x-pixiviz': '1' },
      })
    ).status,
    200,
  );
  assert.equal(
    (await runtime.dispatchFetch(origin + rank, { headers: { 'x-pixiviz-probe': probeKey } })).status,
    200,
  );
  assert.equal(
    (await runtime.dispatchFetch(origin + rank, { headers: { 'x-pixiviz-probe': 'invalid' } })).status,
    403,
  );
});
