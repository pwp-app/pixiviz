import assert from 'node:assert/strict';
import test from 'node:test';
import { validBlurHash } from '../core/images';
import { artwork } from '../core/pixiv/normalize';
import { previewKey } from '../src/lib/client/image-preview';
import { snapshot } from '../src/lib/library';
import { featured } from '../src/lib/featured';
import { art } from './fixtures';

const hash = 'LEHV6nWB2yk8pyo0adR*.7kCMdnj';

test('only bounded, well-formed BlurHashes survive artwork, page, shelf and cover normalization', () => {
  const item = art(516, { width: 1600, height: 900 });
  const input = {
    ...item,
    blurhash: hash,
    meta_pages: [{ image_urls: { ...item.image_urls, blurhash: hash } }],
  };
  const work = artwork(input)!;
  assert.equal(work.image_urls.blurhash, hash);
  assert.equal(work.meta_pages[0].image_urls.blurhash, hash);
  assert.equal(snapshot(work).image_urls.blurhash, hash);
  assert.equal(featured([work], [])[0].blurhash, hash);
  for (const invalid of [
    null,
    {},
    '',
    hash.slice(1),
    hash.slice(0, -1) + '"',
    hash.repeat(100),
    '~0000000',
  ]) {
    assert.equal(validBlurHash(invalid), false);
    assert.equal(artwork({ ...item, blurhash: invalid })?.image_urls.blurhash, undefined);
    assert.equal(
      snapshot({ ...item, image_urls: { ...item.image_urls, blurhash: invalid } }).image_urls.blurhash,
      undefined,
    );
  }
});

test('a preview can follow the artwork across resolutions but never across pages or reuploads', () => {
  const item = art(516);
  const { medium, large } = item.image_urls;
  const original = item.meta_single_page.original_image_url!;
  const key = previewKey(medium);
  assert.ok(key);
  assert.equal(key, previewKey(large));
  assert.equal(key, previewKey(original));
  assert.equal(key, previewKey(original.replace('.jpg', '.png')));
  assert.notEqual(key, previewKey(original.replace('_p0', '_p1')));
  assert.notEqual(key, previewKey(medium.replace('/2026/', '/2025/')));
  assert.notEqual(key, previewKey(art(517).image_urls.medium));
  assert.equal(previewKey('https://example.com/x.png'), '');
});
