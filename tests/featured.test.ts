import assert from 'node:assert/strict';
import test from 'node:test';
import { artwork } from '../core/pixiv/normalize';
import { featured } from '../src/lib/featured';
import { coverResponse } from '../src/lib/server/cover-response';
import { art, pagePath } from './fixtures';

test('home hydration only needs five distinct covers and keeps the same ordering', async () => {
  const ranked = [art(41000, { height: 600 })];
  const related = Array.from({ length: 30 }, (_, i) => art(42000 + i, { height: 500 + i }));
  related[1].user = related[0].user;
  related[3].illust_ai_type = 2;
  const response = Response.json(
    { illusts: related, has_more: true },
    {
      headers: { 'access-control-allow-origin': 'https://gallery.test' },
    },
  );
  const compact = await coverResponse(Promise.resolve(response), () => assert.fail());
  assert.equal(compact.headers.get('access-control-allow-origin'), 'https://gallery.test');
  const { illusts } = await compact.json();
  assert.equal(illusts.length, 5);
  assert.deepEqual(featured(illusts, ranked), featured(related, ranked));
  const denied = new Response(null, { status: 403 });
  assert.equal(await coverResponse(Promise.resolve(denied), () => assert.fail()), denied);
});

test('late covers are discarded after cache warming without changing the first render', async () => {
  const pending = Promise.withResolvers<Response>();
  let warming: Promise<unknown> | undefined;
  const response = await coverResponse(
    pending.promise,
    (task) => {
      warming = task;
    },
    1,
  );
  assert.ok(warming);
  assert.deepEqual(await response.json(), { illusts: [], has_more: false });
  let cancelled = false;
  pending.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    ),
  );
  await warming;
  assert.equal(cancelled, true);
});

test('app-mode cropped large URLs upgrade to full 1200px masters and wide covers expose original sources', () => {
  const path = pagePath(51001);
  const normalized = artwork({
    ...art(51001, { width: 2400, height: 1350 }),
    image_urls: {
      medium: 'https://i.pximg.net/c/540x540_70/img-master' + path + '_p0_master1200.jpg',
      large: 'https://i.pximg.net/c/600x1200_90_webp/img-master' + path + '_p0_master1200.webp',
    },
  });
  assert.ok(normalized);
  assert.equal(normalized.image_urls.large, 'https://i.pximg.net/img-master' + path + '_p0_master1200.jpg');

  const wide = art(51002, { width: 2560, height: 1440 });
  const oversized = art(51003, { width: 6000, height: 4000 });
  const slides = featured([wide, oversized], []);
  assert.equal(slides[0].src, wide.image_urls.large);
  assert.equal(slides[0].original, wide.meta_single_page.original_image_url);
  assert.equal(slides[1].original, undefined);
});
