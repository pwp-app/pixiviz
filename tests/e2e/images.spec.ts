import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { art } from '../fixtures';

const small = readFileSync('static/favicon.png');
const large = readFileSync('static/icons/android-chrome-192x192.png');
const hash = 'LEHV6nWB2yk8pyo0adR*.7kCMdnj';

async function openRank(page: Page, detail = art(521)) {
  const work = art(521);
  work.image_urls.blurhash = hash;
  await page.route('**/v1/illust/rank**', (route) =>
    route.fulfill({ json: { illusts: [work], has_more: false } }),
  );
  await page.route('**/v1/illust/detail**', (route) => route.fulfill({ json: { illust: detail } }));
  await page.route('**/v1/illust/related**', (route) =>
    route.fulfill({ json: { illusts: [], has_more: false } }),
  );
  await page.goto('/collection');
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  return page.locator('article .preview').first();
}

test('the list, detail and viewer upgrade from hash to decoded pixels without refetching the base', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const thumb = Promise.withResolvers<void>();
  const detail = Promise.withResolvers<void>();
  const original = Promise.withResolvers<void>();
  let thumbnails = 0;
  await page.route('**/image/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const medium = path.startsWith('/image/c/');
    if (medium) thumbnails++;
    await (medium ? thumb : path.includes('img-original') ? original : detail).promise;
    await route.fulfill({ contentType: 'image/png', body: medium ? small : large });
  });
  try {
    const card = await openRank(page);
    await expect(card.locator('canvas[data-preview="blurhash"]')).toBeVisible();
    await expect(card.locator('img')).toHaveCSS('opacity', '0');
    thumb.resolve();
    await expect(card.locator('img.loaded')).toHaveCSS('opacity', '1');
    await expect(card.locator('canvas')).toHaveCount(0);
    await card.click();
    const stage = page.locator('.stage .work');
    await expect(stage.locator('img')).toHaveCSS('opacity', '0');
    await expect(stage.locator('canvas[data-preview="image"]')).toHaveJSProperty('width', 64);
    await expect(stage.locator('.loader')).toBeVisible();
    // Open the viewer before the master finishes. Both should use the same thumbnail.
    await stage.click();
    const viewer = page.locator('dialog .surface');
    await expect(viewer.locator('canvas[data-preview="image"]')).toHaveJSProperty('width', 64);
    await expect(viewer.locator('.loader')).toBeVisible();
    detail.resolve();
    await expect(stage.locator('img.loaded')).toHaveCSS('opacity', '1');
    await expect(stage.locator('.loader')).toBeHidden();
    await expect(viewer.locator('canvas')).toHaveJSProperty('width', 192);
    await expect(viewer.locator('img')).toHaveCSS('opacity', '0');
    original.resolve();
    await expect(viewer.locator('img.loaded')).toHaveCSS('opacity', '1');
    await expect(viewer.locator('canvas')).toHaveCount(0);
    await expect(viewer.locator('.loader')).toBeHidden();
    expect(thumbnails).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    thumb.resolve();
    detail.resolve();
    original.resolve();
  }
});

test('SSR images wait for decode even when hydration is delayed and motion is reduced', async ({ page }) => {
  const scripts = Promise.withResolvers<void>();
  await page.route('**/_app/immutable/**/*.js', async (route) => {
    await scripts.promise;
    await route.continue();
  });
  await page.route('**/image/**', (route) => route.fulfill({ contentType: 'image/png', body: large }));
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (!this.src.includes('/image/')) return;
      this.dataset.decoding = 'true';
      await new Promise((resolve) => window.addEventListener('release-decode', resolve, { once: true }));
    };
  });
  const cover = page.locator('section[aria-label="精选插画"] img').first();
  const first = page.locator('article .preview img').first();
  try {
    await page.goto('/', { waitUntil: 'commit' });
    for (const img of [cover, first]) {
      await expect(img).toHaveAttribute('data-decoding', 'true');
      await expect(img).toHaveJSProperty('complete', true);
      await expect(img).toHaveCSS('opacity', '0');
    }
    await page.evaluate(() => window.dispatchEvent(new Event('release-decode')));
    await expect(cover).toHaveCSS('opacity', '1');
    await expect(first).toHaveCSS('opacity', '1');
  } finally {
    scripts.resolve();
  }
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('jindan:2:')));
  await expect(cover).toHaveCSS('opacity', '1');
  await expect(first).toHaveCSS('opacity', '1');
});

test('a previously decoded thumbnail supplies a real BlurHash on reload', async ({ page }) => {
  await page.route('**/image/**', (route) => route.fulfill({ contentType: 'image/png', body: small }));
  await page.goto('/');
  const card = page.locator('article .preview').first();
  await expect(card.locator('img.loaded')).toHaveCSS('opacity', '1');
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('jindan:2:')));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 2000 });
        else setTimeout(resolve, 0);
      }),
  );
  const slow = Promise.withResolvers<void>();
  await page.route('**/image/**41000_p0**', async (route) => {
    await slow.promise;
    await route.fulfill({ contentType: 'image/png', body: small });
  });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(card.locator('canvas[data-preview="blurhash"]')).toBeVisible();
    await expect(card.locator('img')).toHaveCSS('opacity', '0');
  } finally {
    slow.resolve();
  }
  await expect(card.locator('img.loaded')).toHaveCSS('opacity', '1');
  await expect(card.locator('canvas')).toHaveCount(0);
});

test('late loads from an earlier page cannot replace the selected preview', async ({ page }) => {
  const work = art(521, { page_count: 2 });
  work.meta_pages = [0, 1].map((i) => ({
    image_urls: {
      medium: work.image_urls.medium.replace('_p0', '_p' + i),
      large: work.image_urls.large.replace('_p0', '_p' + i),
    },
  }));
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  await page.route('**/image/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.includes('/c/')) await (path.includes('_p0') ? first : second).promise;
    await route.fulfill({ contentType: 'image/png', body: path.includes('_p0') ? small : large });
  });
  try {
    const card = await openRank(page, work);
    await expect(card.locator('img.loaded')).toBeVisible();
    await card.click();
    const workArea = page.locator('.stage .work');
    await expect(workArea.locator('canvas')).toHaveJSProperty('width', 64);
    const pages = page.getByRole('navigation', { name: '作品分页' });
    await expect(pages.locator('img.loaded')).toHaveCount(2);
    await pages.getByRole('button', { name: '第 2 页' }).click();
    await expect(workArea.locator('canvas')).toHaveJSProperty('width', 192);
    first.resolve();
    await expect(workArea.locator('img')).toHaveAttribute('src', /521_p1/);
    await expect(workArea.locator('img')).toHaveCSS('opacity', '0');
    await expect(workArea.locator('canvas')).toHaveJSProperty('width', 192);
    second.resolve();
    await expect(workArea.locator('img.loaded')).toHaveCSS('opacity', '1');
    await expect(workArea.locator('canvas')).toHaveCount(0);
  } finally {
    first.resolve();
    second.resolve();
  }
});

test('exhausting the fallback clears the loader and a retry can reveal the whole image', async ({ page }) => {
  let failing = false;
  await page.route('**/image/**', (route) =>
    failing
      ? route.fulfill({ status: 503, body: 'temporarily unavailable' })
      : route.fulfill({ contentType: 'image/png', body: small }),
  );
  // WebKit and Firefox can reuse decoded pixels for the exact list URL
  // without making a request. Give the fallback its own uncached crop.
  const work = art(521);
  work.image_urls.medium = work.image_urls.medium.replace('480x960', '540x540');
  const card = await openRank(page, work);
  await expect(card.locator('img.loaded')).toBeVisible();
  failing = true;
  await card.click();
  const retry = page.getByRole('button', { name: '重新加载', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.locator('.stage canvas,.stage .loader')).toHaveCount(0);
  failing = false;
  await retry.click();
  await expect(page.locator('.stage img.loaded')).toHaveCSS('opacity', '1');
  await expect(retry).toHaveCount(0);
});
