import assert from 'node:assert/strict';
import test from 'node:test';
import { imageProxy } from '../core/image/handler';
import { activePolicy, api, cacheKey, type ApiEnv } from '../core/pixiv/api';
import { indexWorks } from '../core/pixiv/catalog';
import { parseQuery } from '../core/pixiv/query';
import { snapshots } from '../core/pixiv/storage';
import { remember } from '../core/safety/media';
import { mediaVerdict } from '../src/lib/server/media-verdict';
import { art, database, local, master, mock, pagePath } from './fixtures';

const original = (id: number, page = 0) => '/img-original' + pagePath(id) + '_p' + page + '.jpg';
const image = () => new Response('jpg', { headers: { 'content-type': 'image/jpeg' } });
const proxy = (path: string, env: ApiEnv) =>
  imageProxy(local('/image' + path), {
    request: env.request,
    mediaVerdict: (id, file) => mediaVerdict(env, id, file),
  });

test('integrated previews reuse approved cards and D1 withdrawals override an already approved ID', async (t) => {
  const { DB, sqlite } = database(t);
  const id = 8401;
  const calls: string[] = [];
  const env = {
    DB,
    PIXIV_ACCESS_TOKEN: 'fixture',
    request: mock((url) => {
      calls.push(url.href);
      return image();
    }),
  };
  await indexWorks(DB, activePolicy(env).policy, { illust: art(id) });
  assert.equal((await proxy(master(id), env)).status, 200);
  remember(id, true);
  sqlite.prepare('INSERT INTO art_withdrawals(id,checked) VALUES (?,unixepoch())').run(id);
  assert.equal((await proxy(master(id), env)).status, 403);
  assert.equal((await proxy(original(id), env)).status, 403);
  assert.deepEqual(calls, ['https://i.pximg.net' + master(id)]);
});

test('auto uses the app pool for original images and only fetches exact paths from filtered details', async (t) => {
  const { DB } = database(t);
  const id = 8402;
  const calls: [string, string | null][] = [];
  const env = {
    DB,
    PIXIV_MODE: 'auto',
    PIXIV_TOKEN_POOL: JSON.stringify([{ id: 'a', accessToken: 'fixture' }]),
    request: mock((url, init) => {
      calls.push([url.hostname + url.pathname, new Headers(init.headers).get('authorization')]);
      if (url.hostname === 'i.pximg.net') return image();
      return Response.json({
        illust: art(id, {
          page_count: 2,
          meta_pages: [0, 1].map((n) => ({
            image_urls: { ...art(id).image_urls, original: 'https://i.pximg.net' + original(id, n) },
          })),
        }),
      });
    }),
  };
  assert.equal((await proxy(original(id), env)).status, 200);
  assert.equal((await proxy(original(id, 2), env)).status, 403);
  assert.equal((await proxy(original(id).replace('.jpg', '.png'), env)).status, 403);
  assert.equal((await proxy(original(id, 1), env)).status, 200);
  assert.deepEqual(calls, [
    ['app-api.pixiv.net/v1/illust/detail', 'Bearer fixture'],
    ['i.pximg.net' + original(id), null],
    ['i.pximg.net' + original(id, 1), null],
  ]);
});

test('app ZIP checks reuse authenticated animation metadata, never a guessed archive URL', async (t) => {
  const { DB } = database(t);
  const id = 8403;
  const zip = '/img-zip-ugoira' + pagePath(id) + '_ugoira1920x1080.zip';
  const calls: string[] = [];
  const env = {
    DB,
    PIXIV_MODE: 'app',
    PIXIV_ACCESS_TOKEN: 'fixture',
    request: mock((url) => {
      calls.push(url.pathname);
      if (url.hostname === 'i.pximg.net')
        return new Response('zip', { headers: { 'content-type': 'application/zip' } });
      if (url.pathname === '/v1/illust/detail') return Response.json({ illust: art(id, { type: 'ugoira' }) });
      return Response.json({
        ugoira_metadata: {
          zip_urls: { medium: 'https://i.pximg.net' + zip },
          frames: [{ file: '000.jpg', delay: 25 }],
        },
      });
    }),
  };
  assert.equal((await api(local('/v1/ugoira/meta?id=' + id), env)).status, 200);
  assert.equal((await proxy(zip.replace('1920', '1280'), env)).status, 403);
  assert.equal((await proxy(zip, env)).status, 200);
  assert.deepEqual(calls, ['/v1/illust/detail', '/v1/ugoira/metadata', zip]);
});

test('auto never falls through to a guest or an ID-only verdict after a denial or rate limit', async () => {
  for (const [id, status, reply] of [
    [8404, 403, Response.json({ illust: { ...art(8404), x_restrict: 1 } })],
    [8405, 403, Response.json({ illust: { ...art(8405), tags: [{ name: 'R-18G' }] } })],
    [8406, 403, new Response(null, { status: 403 })],
    [8407, 404, new Response(null, { status: 404 })],
    [8408, 429, new Response(null, { status: 429 })],
  ] as const) {
    remember(id, true);
    const calls: string[] = [];
    const response = await proxy(original(id), {
      PIXIV_ACCESS_TOKEN: 'fixture',
      request: mock((url) => {
        calls.push(url.hostname);
        return reply;
      }),
    });
    assert.equal(response.status, status);
    assert.deepEqual(calls, ['app-api.pixiv.net']);
  }
});

test('app images enforce the configured decision model even on a miss with an old approved card', async (t) => {
  const { DB } = database(t);
  const id = 8409;
  const calls: string[] = [];
  const env = {
    DB,
    PIXIV_ACCESS_TOKEN: 'fixture',
    OPENROUTER_API_KEY: 'test',
    request: mock((url) => {
      calls.push(url.hostname);
      if (url.hostname === 'openrouter.ai')
        return Response.json({ answers: { q0: { type: 'noul', noul: 0.99 } } });
      return Response.json({ illust: art(id) });
    }),
  };
  await indexWorks(DB, activePolicy({ ...env, DECISION_MODE: 'off' }).policy, { illust: art(id) });
  assert.equal((await proxy(master(id), env)).status, 403);
  assert.deepEqual(calls, ['app-api.pixiv.net', 'openrouter.ai']);
});

test('stale API snapshots do not authorize originals during a provider outage', async (t) => {
  const { DB } = database(t);
  const id = 8410;
  const env = {
    DB,
    PIXIV_MODE: 'app',
    PIXIV_ACCESS_TOKEN: 'fixture',
    request: mock(() => new Response(null, { status: 500 })),
  };
  const q = parseQuery(new URL(local('/v1/illust/detail?id=' + id).url));
  const key = cacheKey(q, activePolicy(env).policy);
  await snapshots(DB).put(
    key,
    JSON.stringify({ source: 'app', created: Date.now() - 3600000, data: { illust: art(id) } }),
  );
  assert.equal((await proxy(original(id), env)).status, 503);
});

test('auto without an account retains the guest check', async () => {
  const id = 8411;
  const calls: string[] = [];
  const response = await proxy(master(id), {
    request: mock((url) => {
      calls.push(url.hostname);
      return url.hostname === 'www.pixiv.net' ? Response.json({ body: art(id) }) : image();
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ['www.pixiv.net', 'i.pximg.net']);
});
