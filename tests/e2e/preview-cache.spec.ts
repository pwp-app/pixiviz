import { expect, type Page } from '@playwright/test';
import { pwa } from './offline';
import { pagePath } from '../fixtures';
import { policyHash } from '../../core/safety/version';

const suffix = pagePath(889900) + '_p0_master1200';
const thumbnail = '/image/c/600x1200_90/img-master' + suffix;

async function load(page: Page, ...urls: string[]) {
  return page.evaluate(
    (paths) =>
      Promise.all(
        paths.map(async (path) => {
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.src = path;
          await image.decode();
          return image.naturalWidth;
        }),
      ),
    urls,
  );
}

async function entries(page: Page) {
  return page.evaluate(async () => {
    const found = [];
    for (const name of await caches.keys()) {
      if (!name.includes('thumbs-')) continue;
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        found.push({ key: request.url, mime: response?.headers.get('content-type') });
      }
    }
    return found;
  });
}

async function start(page: Page) {
  await page.goto('/history');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

pwa(
  'all codecs and proxy hosts share one stored copy and one in-flight thumbnail',
  async ({ page, origin, disconnect }) => {
    await start(page);
    const webp = thumbnail.replace('_90/', '_90_webp/') + '.webp';
    const avif = thumbnail.replace('_90/', '_90_avif/') + '.avif';
    expect(await load(page, thumbnail + '.png', webp, avif)).toEqual([192, 192, 192]);
    expect(origin.imageRequests).toHaveLength(1);
    const expected = [
      {
        key: origin.url + '/_pixiviz/thumbs/c/600x1200_90/img-master/889900_p0_master1200',
        mime: 'image/png',
      },
    ];
    await expect.poll(() => entries(page)).toEqual(expected);
    await disconnect();
    expect(
      await load(page, 'https://node-a.invalid' + webp, 'https://node-b.invalid' + thumbnail + '.jpg'),
    ).toEqual([192, 192]);
    expect(await entries(page)).toEqual(expected);
  },
);

pwa(
  'different pages and crops have their own slots, replacements overwrite and originals stay out',
  async ({ page, origin }) => {
    await start(page);
    const master = '/image/img-master' + suffix;
    const original = '/image/img-original' + pagePath(889900) + '_p0.png';
    expect(
      await load(
        page,
        original,
        master + '.png',
        thumbnail + '.png',
        thumbnail.replace('_p0', '_p1') + '.png',
      ),
    ).toEqual([192, 192, 192, 192]);
    await expect.poll(async () => (await entries(page)).length).toBe(3);
    expect(origin.imageRequests).toHaveLength(4);
    expect((await entries(page)).some((item) => item.key.includes('original'))).toBe(false);
    const replacement = thumbnail.replace('/07/01/', '/07/02/');
    expect(await load(page, replacement + '.png')).toEqual([512]);
    expect(await load(page, thumbnail + '.webp')).toEqual([192]);
    expect(await load(page, replacement + '.avif')).toEqual([512]);
    expect(origin.imageRequests).toHaveLength(6);
    expect(await entries(page)).toHaveLength(3);
  },
);

pwa(
  'upgrading coalesces eligible old entries without refreshing their age or fetching them again',
  async ({ page, origin, context }) => {
    // Keep the previous document open through activation. Ephemeral WebKit
    // contexts can discard the cache when the last same-origin page unloads.
    const previous = await context.newPage();
    await previous.goto('/favicon.png');
    const savedAt = String(Date.now() - 3600000);
    await previous.evaluate(
      async ({ thumbnail, policyHash, savedAt }) => {
        const cache = await caches.open('pixiviz-v2-thumbs-v2-' + policyHash);
        const bytes = await (await fetch('/icons/android-chrome-192x192.png')).arrayBuffer();
        const put = (url: string, time: string) =>
          cache.put(
            url,
            new Response(bytes, {
              headers: {
                'content-type': 'image/png',
                'content-length': String(bytes.byteLength),
                'x-saved-at': time,
              },
            }),
          );
        await put('https://node-a.invalid' + thumbnail + '.webp?format=webp', String(Number(savedAt) - 5000));
        await put('https://node-b.invalid' + thumbnail + '.jpg?format=source', savedAt);
        await put(thumbnail.replace('img-master', 'img-original') + '.png?format=source', savedAt);
        await put(thumbnail.replace('_p0', '_p1') + '.jpg?format=avif', '1');
      },
      { thumbnail, policyHash, savedAt },
    );
    await start(page);
    await previous.close();
    const items = await entries(page);
    expect(items).toHaveLength(1);
    expect(
      await page.evaluate(async (key) => (await caches.match(key))?.headers.get('x-saved-at'), items[0].key),
    ).toBe(savedAt);
    expect(await load(page, thumbnail + '.avif')).toEqual([192]);
    expect(origin.imageRequests).toHaveLength(0);
  },
);
