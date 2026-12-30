import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { cacheSize, previews, previewLimit } from '../core/image/cache';
import { canConvert, preferredFormat } from '../core/image/format';
import { imageProxy } from '../core/image/handler';
import { convert } from '../services/convert';
import { imageCacheIdentity, isCacheableImagePath } from '../src/lib/image-cache-guard';
import { local, master, mock, pagePath } from './fixtures';

const png = new Uint8Array(readFileSync('static/icons/android-chrome-192x192.png'));
const path = (id: number) => '/image' + master(id).replace('.jpg', '.png');
const file = (extra = {}) =>
  new Response(png, {
    headers: {
      'content-type': 'image/png',
      'content-length': String(png.length),
      'accept-ranges': 'bytes',
      etag: '"png"',
      'last-modified': new Date(0).toUTCString(),
      ...extra,
    },
  });
const allowed = async () => true;

test('explicit acceptable image codecs only, with quality ordering and APNG protection', () => {
  assert.equal(preferredFormat('image/webp,image/avif,image/*,*/*;q=0.8'), 'avif');
  assert.equal(preferredFormat('image/avif; q=0.5, IMAGE/WEBP'), 'webp');
  assert.equal(preferredFormat('image/webp;q=1.0,image/avif;q=0'), 'webp');
  for (const accept of [
    null,
    'image/*,*/*',
    'image/webp2',
    'image/avif;q=0, image/webp;q=0',
    'image/webp;q=bad',
  ]) {
    assert.equal(preferredFormat(accept), undefined);
  }
  assert.equal(canConvert(png, 'image/png'), true);
  const animated = png.slice();
  animated.set(new TextEncoder().encode('acTL'), 37);
  assert.equal(canConvert(animated, 'image/png'), false);
  assert.equal(canConvert(png, 'image/gif'), false);
});

test('real WebP and AVIF encodes are smaller, decodable, cached independently and never reuse source validators', async () => {
  let loads = 0;
  let encodes = 0;
  const env = {
    mediaVerdict: allowed,
    request: mock(() => {
      loads++;
      return file();
    }),
    previews: previews(),
    ALLOWED_ORIGINS: 'https://a.test,https://b.test',
    convert: (async (...args) => {
      encodes++;
      return convert(...args);
    }) as typeof convert,
  };
  for (const origin of ['https://a.test', 'https://b.test']) {
    for (const format of ['avif', 'webp', 'png']) {
      const result = await imageProxy(
        local(path(81001), { headers: { accept: 'image/' + format, origin } }),
        env,
      );
      const bytes = new Uint8Array(await result.arrayBuffer());
      assert.equal(result.headers.get('content-type'), 'image/' + format);
      assert.equal(result.headers.get('content-length'), String(bytes.length));
      assert.equal(result.headers.get('access-control-allow-origin'), origin);
      assert.equal(result.headers.get('vary'), 'Accept, Origin');
      if (format === 'png') {
        assert.deepEqual(bytes, png);
        assert.equal(result.headers.get('etag'), '"png"');
      } else {
        assert.ok(bytes.length < png.length);
        for (const header of ['etag', 'last-modified', 'accept-ranges'])
          assert.equal(result.headers.get(header), null);
        const decoder = sharp(bytes);
        assert.equal((await decoder.metadata()).format, format === 'avif' ? 'heif' : format);
        const { info } = await decoder.raw().toBuffer({ resolveWithObject: true });
        assert.deepEqual([info.width, info.height], [192, 192]);
      }
    }
  }
  assert.equal(loads, 3);
  assert.equal(encodes, 2);
});

test('LRU hits promote entries within a byte budget and replacement never extends unrelated lifetimes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  assert.equal(cacheSize('0'), 0);
  assert.equal(cacheSize('-1'), 32 * 1024 * 1024);
  assert.equal(cacheSize('999999999', true), 8 * 1024 * 1024);
  const cache = previews(undefined, { maxSize: png.length * 2 });
  await cache.write('a', file());
  await cache.write('b', file());
  t.mock.timers.tick(200000);
  assert.ok(await cache.read('a'));
  await cache.write('c', file());
  assert.equal(await cache.read('b'), undefined);
  assert.ok(await cache.read('a'));
  await cache.write('c', file());
  assert.ok(await cache.read('a'));
  t.mock.timers.tick(100001);
  assert.equal(await cache.read('a'), undefined);
  assert.ok(await cache.read('c'));
  for (const maxSize of [0, png.length - 1]) {
    const tiny = previews(undefined, { maxSize });
    await tiny.write('a', file());
    assert.equal(await tiny.read('a'), undefined);
  }
});

test('Worker preview hits share source bytes across Accept variants and isolate origins and revisions', async () => {
  const map = new Map<string, Response>();
  const cache = {
    async match(key: string) {
      return map.get(key)?.clone();
    },
    async put(key: string, value: Response) {
      map.set(key, value);
    },
    async delete(key: string) {
      return map.delete(key);
    },
  };
  const headers = { origin: 'https://a.test', accept: 'image/avif;q=0, image/webp, */*' };
  const requested: (string | null)[] = [];
  const env = {
    ALLOWED_ORIGINS: 'https://a.test,https://b.test',
    imageNode: 'https://node.test',
    imagePolicy: () => 'node/1',
    mediaVerdict: allowed,
    request: mock((url, init) => {
      assert.equal(url.host, 'node.test');
      requested.push(new Headers(init.headers).get('accept'));
      return file();
    }),
    previews: previews(undefined, { cache }),
  };
  const get = () => imageProxy(local(path(81002), { headers }), env);
  await get();
  assert.equal(map.size, 1);
  const entry = [...map.values()][0];
  assert.equal(entry.headers.has('access-control-allow-origin'), false);
  headers.origin = 'https://b.test';
  env.previews = previews(undefined, { cache });
  assert.equal((await get()).headers.get('access-control-allow-origin'), headers.origin);
  map.clear();
  await get();
  env.imagePolicy = () => 'node/2';
  await get();
  headers.accept = 'image/avif,image/webp';
  await get();
  assert.deepEqual(requested, ['*/*', '*/*']);
  const source = await get();
  assert.equal(source.headers.get('content-type'), 'image/png');
  assert.equal(source.headers.get('vary'), 'Origin');
  assert.deepEqual(new Uint8Array(await source.arrayBuffer()), png);
});

test('originals, ZIPs, ranges, downloads, validators, oversize and unbounded responses bypass both caches and codecs', async () => {
  const original = '/image/img-original' + pagePath(81003) + '_p0.png';
  const cropped = original.replace('/img-original/', '/c/480x960/IMG-ORIGINAL/');
  const zip = '/image/img-zip-ugoira' + pagePath(81004) + '_ugoira600x600.zip';
  for (const src of [original, cropped, zip]) assert.equal(isCacheableImagePath(src), false);
  let loads = 0,
    encodes = 0,
    writes = 0;
  const env = {
    mediaVerdict: allowed,
    request: mock((url) => {
      loads++;
      return url.pathname.endsWith('.zip') ? file({ 'content-type': 'application/zip' }) : file();
    }),
    previews: previews(undefined, {
      cache: {
        async match() {
          return undefined;
        },
        async put() {
          writes++;
        },
        async delete() {
          return false;
        },
      },
    }),
    convert: async () => {
      encodes++;
      return undefined;
    },
  };
  const cases: [string, Record<string, string>][] = [
    [original, {}],
    [cropped, {}],
    [zip, {}],
    [path(81005), { range: 'bytes=0-10' }],
    [path(81005), { 'if-none-match': '"old"' }],
    [path(81005), { accept: 'application/octet-stream' }],
  ];
  for (const [src, extra] of cases) {
    for (let i = 0; i < 2; i++) {
      const result = await imageProxy(local(src, { headers: { accept: 'image/avif', ...extra } }), env);
      assert.equal(result.status, 200);
      assert.match(result.headers.get('cache-control') || '', /no-store/);
      assert.deepEqual(new Uint8Array(await result.arrayBuffer()), png);
    }
  }
  assert.equal(loads, cases.length * 2);
  for (const response of [
    file({ 'content-length': String(previewLimit + 1) }),
    file({ 'cache-control': 'private' }),
    new Response(png, { headers: { 'content-type': 'image/png' } }),
  ]) {
    const result = await imageProxy(local(path(81006), { headers: { accept: 'image/avif' } }), {
      ...env,
      request: mock(() => response),
    });
    assert.match(result.headers.get('cache-control') || '', /no-store/);
    await result.body?.cancel();
  }
  assert.equal(encodes, 0);
  assert.equal(writes, 0);
});

test('conversion failures, non-beneficial output and explicit no-transform keep original bytes', async () => {
  const blocked = async () => {
    throw Error('codec unavailable');
  };
  for (const codec of [blocked, async () => png, async () => new Uint8Array(png.length + 10)]) {
    const response = await imageProxy(local(path(81007), { headers: { accept: 'image/avif' } }), {
      mediaVerdict: allowed,
      request: mock(() => file()),
      previews: previews(),
      convert: codec,
    });
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
  }
  const response = await imageProxy(local(path(81007), { headers: { accept: 'image/webp' } }), {
    mediaVerdict: allowed,
    request: mock(() => file({ 'cache-control': 'no-transform' })),
    previews: previews(),
    convert,
  });
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
});

test('a limited local review bypasses warm preview bytes and never replaces them', async () => {
  let loads = 0;
  let localOnly = false;
  const env = {
    mediaVerdict: async () => (localOnly ? ('local-only' as const) : true),
    request: mock(() => {
      loads++;
      return file();
    }),
    previews: previews(),
    convert,
  };
  const get = () => imageProxy(local(path(81008), { headers: { accept: 'image/webp' } }), env);
  assert.equal((await get()).headers.get('content-type'), 'image/webp');
  localOnly = true;
  const live = await get();
  assert.match(live.headers.get('cache-control')!, /no-store/);
  assert.equal(live.headers.get('content-type'), 'image/png');
  localOnly = false;
  assert.equal((await get()).headers.get('content-type'), 'image/webp');
  assert.equal(loads, 2);
});

test('a truncated or oversized body cannot enter the byte bounded LRU', async () => {
  const cache = previews();
  for (const length of [png.length - 1, png.length + 1]) {
    await assert.rejects(cache.write('a', file({ 'content-length': String(length) })), /length/);
    assert.equal(await cache.read('a'), undefined);
  }
});

test(
  'Worker forwards the first chunk before completion and only persists complete previews',
  { timeout: 3000 },
  async () => {
    const pending: Promise<unknown>[] = [];
    const stored = new Map<string, Response>();
    const cache = previews((task) => pending.push(task), {
      cache: {
        async match(key) {
          return stored.get(key)?.clone();
        },
        async put(key, value) {
          stored.set(key, value);
        },
        async delete(key) {
          return stored.delete(key);
        },
      },
    });
    for (const complete of [true, false]) {
      const id = complete ? 81010 : 81011;
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          controller.enqueue(png.slice(0, 12));
        },
      });
      const req = local(path(id), { headers: { accept: 'image/avif,image/webp', origin: 'https://a.test' } });
      const key = cache.key(req, path(id))!;
      const res = await imageProxy(req, {
        mediaVerdict: allowed,
        previews: cache,
        ALLOWED_ORIGINS: 'https://a.test',
        request: mock(
          () =>
            new Response(body, {
              headers: { 'content-type': 'image/png', 'content-length': String(png.length) },
            }),
        ),
      });
      const reader = res.body!.getReader();
      assert.deepEqual((await reader.read()).value, png.slice(0, 12));
      assert.equal(await cache.read(key), undefined);
      assert.equal(stored.has(key), false);
      if (complete) stream.enqueue(png.slice(12));
      stream.close();
      if (complete) assert.deepEqual((await reader.read()).value, png.slice(12));
      assert.ok((await reader.read()).done);
      await Promise.all(pending);
      assert.equal(stored.has(key), complete);
      if (complete) {
        assert.equal(stored.get(key)?.headers.has('access-control-allow-origin'), false);
        assert.deepEqual(new Uint8Array(await (await cache.read(key))!.arrayBuffer()), png);
      } else assert.equal(await cache.read(key), undefined);
    }
  },
);

test('SW keys omit the node and codec, preserve page, crop and variant, and track replacement time', () => {
  const base = 'https://pixiviz.test';
  const image = '/image/c/600x1200_90' + master(101);
  const identity = (src: string) => imageCacheIdentity(new URL(src, base), base);
  const key = identity(image)!;
  assert.ok(key);
  for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif']) {
    const same = image.replace('_90/', '_90_' + ext + '/').replace('.jpg', '.' + ext);
    assert.deepEqual(identity('https://another.test' + same), key);
  }
  for (const different of [
    image.replace('101_', '102_'),
    image.replace('_p0', '_p1'),
    image.replace('600x1200', '240x480'),
    image.replace('600x1200_90', '600x1200_90_a2'),
    image.replace('_master1200', '_square1200'),
    image.replace('img-master', 'user-profile'),
    image.replace('img-master', 'custom-thumb'),
  ]) {
    const other = identity(different);
    assert.ok(other);
    assert.notEqual(other.key, key.key);
  }
  const next = identity(image.replace('/2026/', '/2027/'))!;
  assert.equal(next.key, key.key);
  assert.ok(next.revision > key.revision);
  for (const excluded of [
    image.replace('img-master', 'img-original'),
    image + '?private=1',
    'http://external.test' + image,
    '/image/health',
    '/other' + image,
  ]) {
    assert.equal(identity(excluded), undefined);
  }
});
