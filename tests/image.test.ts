import test from 'node:test';
import assert from 'node:assert/strict';
import { imageProxy } from '../core/image/handler';
import { previews } from '../core/image/cache';
import { validPath, imagePath, proxyPaths } from '../core/images';
import { art, local, master, mock, pagePath } from './fixtures';

const requestFor = (id: number, init?: RequestInit) => local('/image' + master(id), init);
const image = () =>
  new Response('jpg', {
    headers: {
      'content-type': 'image/jpeg',
      'content-length': '3',
      'set-cookie': 'upstream=never',
      etag: '"one"',
    },
  });

test('fixed upstream, explicit paths, origin checks and no open forwarder', async () => {
  let sent = 0;
  const env = {
    ALLOWED_ORIGINS: 'https://reader.test',
    request: mock(() => {
      sent++;
      return image();
    }),
  };
  for (const path of [
    '/image/https://example.com',
    '/image//other.test/file',
    '/image/' + encodeURIComponent('https://example.com'),
    '/image' + master(44) + '?url=https://example.com',
    '/image/img-original' + pagePath(44) + '_p0.zip',
    '/v1/ping',
  ]) {
    assert.ok((await imageProxy(local(path), env)).status >= 400);
  }
  assert.equal((await imageProxy(requestFor(50, { method: 'POST' }), env)).status, 405);
  assert.equal(
    (
      await imageProxy(
        requestFor(50, { headers: { Origin: 'https://reader.test', Range: 'bytes=1-3,6-9' } }),
        env,
      )
    ).status,
    416,
  );
  assert.equal((await imageProxy(requestFor(50), env)).status, 403);
  assert.equal(
    (await imageProxy(requestFor(50, { headers: { 'sec-fetch-site': 'cross-site' } }), env)).status,
    403,
  );
  assert.equal(
    (await imageProxy(requestFor(50, { headers: { Origin: 'https://unknown.test' } }), env)).status,
    403,
  );
  const preflight = await imageProxy(
    requestFor(50, { method: 'OPTIONS', headers: { Origin: 'https://reader.test' } }),
    env,
  );
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://reader.test');
  assert.equal(sent, 0);
  assert.equal(imagePath('https://i.pximg.net.example.com' + master(50)), '');
  assert.equal(imagePath('http://i.pximg.net' + master(50)), '');
  assert.deepEqual(proxyPaths('https://i.pximg.net' + master(50) + '?extra', ['https://cdn.test']), [
    'https://cdn.test/image' + master(50),
    '/image' + master(50),
  ]);
});

test('standalone proxy requests age metadata before bytes and caches a negative decision', async () => {
  const urls: string[] = [];
  const env = {
    request: mock((url, init) => {
      urls.push(url.href);
      assert.equal(init.credentials, 'omit');
      return Response.json({ body: { ...art(8201), xRestrict: 2 } });
    }),
  };
  for (let i = 0; i < 2; i++) assert.equal((await imageProxy(requestFor(8201), env)).status, 403);
  assert.deepEqual(urls, ['https://www.pixiv.net/ajax/illust/8201?lang=zh']);
  for (const [id, body] of [
    [8202, { id: 8202 }],
    [8203, art(99)],
    [8204, { ...art(8204), tags: ['R-18G'] }],
  ] as const) {
    assert.equal(
      (await imageProxy(requestFor(id), { request: mock(() => Response.json({ body })) })).status,
      403,
    );
  }
});

test('constrained public cache respects revocation and never stores cookies or prior CORS decisions', async () => {
  const pending: Promise<unknown>[] = [];
  let sent = 0;
  let permitted = true;
  const env = {
    ALLOWED_ORIGINS: 'https://a.test,https://b.test',
    mediaVerdict: async () => permitted,
    previews: previews((p) => pending.push(p)),
    request: mock((url, init) => {
      sent++;
      assert.equal(url.href, 'https://i.pximg.net' + master(8205));
      assert.equal(init.redirect, 'manual');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('referer'), 'https://www.pixiv.net/');
      assert.equal(headers.get('cookie'), null);
      assert.equal(headers.get('authorization'), null);
      return image();
    }),
  };
  for (const origin of ['https://a.test', 'https://b.test']) {
    const result = await imageProxy(
      requestFor(8205, { headers: { origin, authorization: 'do-not-forward', cookie: 'private=1' } }),
      env,
    );
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('set-cookie'), null);
    assert.equal(result.headers.get('access-control-allow-origin'), origin);
    assert.equal(await result.text(), 'jpg');
    await Promise.all(pending);
  }
  assert.equal(sent, 1);
  permitted = false;
  assert.equal((await imageProxy(requestFor(8205), env)).status, 403);
  assert.equal(sent, 1);
});

test('ranges, conditional responses and ZIP types, never HTML or unexpected redirects', async () => {
  const env = { mediaVerdict: async () => true };
  const ranged = await imageProxy(requestFor(8301, { headers: { range: 'bytes=0-2' } }), {
    ...env,
    request: mock((_, init) => {
      assert.equal(new Headers(init.headers).get('range'), 'bytes=0-2');
      return new Response('123', {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-2/5', 'content-type': 'image/jpeg' },
      });
    }),
  });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 0-2/5');
  const unmodified = await imageProxy(requestFor(8302, { headers: { 'If-None-Match': 'x' } }), {
    ...env,
    request: mock((_, init) => {
      assert.equal(new Headers(init.headers).get('if-none-match'), 'x');
      return new Response(null, { status: 304 });
    }),
  });
  assert.equal(unmodified.status, 304);
  for (const response of [
    new Response('text', { headers: { 'content-type': 'text/html' } }),
    new Response('jpg', {
      headers: { 'content-type': 'image/jpeg', 'content-length': String(129 * 1024 * 1024) },
    }),
    Response.redirect('https://outside.test/'),
    new Response('vector', { headers: { 'content-type': 'image/svg+xml' } }),
  ]) {
    assert.equal((await imageProxy(requestFor(8303), { ...env, request: mock(() => response) })).status, 502);
  }
  const zip = '/img-zip-ugoira' + pagePath(8304) + '_ugoira1920x1080.zip';
  assert.ok(validPath(zip));
  const response = await imageProxy(local('/image' + zip), {
    ...env,
    request: mock(() => new Response('zip', { headers: { 'content-type': 'application/octet-stream' } })),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'), 'attachment');
  assert.equal(response.headers.get('content-type'), 'application/zip');
});

test('standalone image proxy checks the metadata envelope before accessing a file', async () => {
  let requests = 0;
  const result = await imageProxy(requestFor(9320), {
    request: mock((url) => {
      requests++;
      assert.equal(url.hostname, 'www.pixiv.net');
      return Response.json({ isR18: true, body: { id: 9320, xRestrict: 0 } });
    }),
  });
  assert.equal(result.status, 403);
  assert.equal(requests, 1);
});
