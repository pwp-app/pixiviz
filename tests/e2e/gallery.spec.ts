import { backToTop } from './back-to-top';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { unzipSync, zipSync } from 'fflate';
import { art, pagePath } from '../fixtures';

const image = readFileSync('static/favicon.png');
const zip = Buffer.from(zipSync({ '000.png': image, '001.png': image }));
const artist = art(93).user;
const gallery = (first: number, size: number) =>
  Array.from({ length: size }, (_, i) =>
    art(first + i, {
      width: 1000,
      height: i % 3 === 0 ? 530 : 1200 + (i % 4) * 130,
      rank: i + 1,
    }),
  );
const detail = (id: number) => {
  const work = art(id);
  if (id === 72) work.caption = '山光忽西落，池月渐东上。\n'.repeat(9);
  if (id === 901) work.type = 'ugoira';
  else {
    work.page_count = 3;
    work.meta_pages = [0, 1, 2].map((index) => ({
      image_urls: {
        ...work.image_urls,
        original: 'https://i.pximg.net/img-original' + pagePath(id) + '_p' + index + '.png',
      },
    }));
  }
  return work;
};

async function galleryPage(page: Page, longLists = false) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/image/**', async (route) => {
    const archive = route.request().url().endsWith('.zip');
    await route.fulfill({
      body: archive ? zip : image,
      contentType: archive ? 'application/zip' : 'image/png',
    });
  });
  const pages: string[] = [];
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const id = Number(url.searchParams.get('id'));
    const number = Number(url.searchParams.get('page') || 1);
    const key = url.pathname.slice(4);
    pages.push(key + '-' + number);
    let json: unknown;
    switch (key) {
      case 'illust/rank':
        json = { illusts: gallery(number === 1 ? 101 : 131, 30), has_more: number === 1, date: '2026-10-15' };
        break;
      case 'illust/related':
        json = { illusts: gallery(id + 300, 18), has_more: false };
        break;
      case 'illust/detail':
        json = { illust: detail(id) };
        break;
      case 'illust/search':
        json = { illusts: gallery(71, longLists ? 18 : 9), has_more: false };
        break;
      case 'search/suggestions':
        json = ['湖畔', '湖上'];
        break;
      case 'user/search':
        json = {
          user_previews: Array.from({ length: longLists ? 16 : 1 }, (_, i) => ({
            user: art(93 + i).user,
            illusts: gallery(91 + i, 3),
          })),
          has_more: false,
        };
        break;
      case 'user/detail':
        json = { user: artist, profile: { region: '東京', total_illusts: 3, total_manga: 0 } };
        break;
      case 'user/illusts':
        json = { illusts: gallery(91, longLists ? 18 : 3), has_more: false };
        break;
      case 'ugoira/meta':
        json = {
          ugoira_metadata: {
            zip_urls: { medium: 'https://i.pximg.net/img-zip-ugoira' + pagePath(901) + '_ugoira600x600.zip' },
            frames: [
              { file: '000.png', delay: 300 },
              { file: '001.png', delay: 300 },
            ],
          },
        };
        break;
      default:
        return route.abort();
    }
    await route.fulfill({ json });
  });
  await page.goto('/collection');
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  return { pages, errors };
}
async function search(page: Page, word: string, author = false) {
  if ((page.viewportSize()?.width ?? 0) <= 940) await page.getByRole('button', { name: '打开搜索' }).click();
  if (author) {
    await page.getByRole('combobox', { name: '搜索类型' }).filter({ visible: true }).click();
    await page.getByRole('option', { name: '画师' }).click();
  }
  const field = page.getByRole('combobox', { name: author ? '搜索画师' : '搜索插画' });
  await field.fill(word);
  await field.press('Enter');
}

test('dynamic cover, masonry pagination and a visible back button outside the artwork', async ({
  page,
  isMobile,
}) => {
  const { pages, errors } = await galleryPage(page);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '发现' }).click();
  await expect(page.locator('h1')).toContainText('湖上 401');
  await expect(page.getByText('精选作品', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '下一幅' }).click();
  await expect(page.locator('h1')).toContainText('湖上 404');
  expect(
    await page
      .getByText('精选作品', { exact: true })
      .evaluate((node) => getComputedStyle(node, '::before').content),
  ).toBe('none');
  await expect(page.locator('article')).toHaveCount(30);
  // WebKit can reserve space for a custom scrollbar inside the visual
  // viewport even when scrollWidth equals innerWidth. Exercise actual scroll.
  const drift = await page.evaluate(async () => {
    window.scrollTo(80, 0);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const offset = window.scrollX;
    window.scrollTo(0, 0);
    return offset;
  });
  expect(drift).toBe(0);
  const inset = (await page.locator('header.wrap').boundingBox())!.y;
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator('article')).toHaveCount(60);
  expect((await page.locator('header.wrap').boundingBox())!.y).toBeCloseTo(inset, 0);
  if ((page.viewportSize()?.width ?? 0) < 680) {
    const nav = await page.getByRole('navigation', { name: '主导航' }).boundingBox();
    expect(nav!.y).toBeGreaterThan(page.viewportSize()!.height - 150);
    expect(nav!.y + nav!.height).toBeLessThan(page.viewportSize()!.height - 8);
    expect(nav!.x).toBeGreaterThan(8);
  }
  expect(pages).toContain('illust/rank-2');
  await page.getByRole('link', { name: /^查看作品 湖上 145，/ }).click();
  await expect(page.locator('h1')).toHaveText('湖上 145');
  const back = page.getByRole('button', { name: '返回', exact: true });
  await expect(back).toHaveText('返回');
  await expect(back).toBeInViewport({ ratio: 1 });
  const toolbar = (await page.locator('.detail .toolbar').boundingBox())!;
  const stage = (await page.locator('.stage').boundingBox())!;
  if (isMobile) {
    expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(stage.y);
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator('.stage .expand')).toBeHidden();
    await back.tap();
  } else {
    expect(Math.abs(stage.y)).toBeLessThan(1);
    expect(toolbar.x).toBeGreaterThanOrEqual(stage.x + stage.width);
    await page.mouse.move(2, 400);
    await expect(page.locator('.stage .expand')).toHaveCSS('opacity', '0');
    await expect(back).toHaveCSS('opacity', '1');
    await page.locator('.stage').hover();
    await expect(page.locator('.stage .expand')).toHaveCSS('opacity', '1');
    await back.click();
  }
  await expect(page.locator('article')).toHaveCount(60);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await backToTop(page, 'restored');
  await expect(page.locator('article')).toHaveCount(60);
  expect(errors).toEqual([]);
});

test('pagination waits quietly and keeps the masonry and footer stable on a slow page', async ({ page }) => {
  await page.clock.install();
  const { pages, errors } = await galleryPage(page);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  const cards = page.locator('article');
  await expect(cards).toHaveCount(30);
  const tail = page.locator('.tail');
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const originalHeight = await height();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/v1/illust/rank?**', async (route) => {
    await pending;
    await route.fallback();
  });
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
  const positions = () =>
    cards.evaluateAll((elements) => elements.slice(0, 30).map((el) => el.getBoundingClientRect().toJSON()));
  let before;
  try {
    // The page request starts before the tail reaches the thumbnail reveal margin.
    await tail.evaluate((el) => scrollBy(0, el.getBoundingClientRect().top - innerHeight - 750));
    await expect(tail.getByRole('button')).toHaveCount(0);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    before = await positions();
    await page.clock.runFor(150);
    await expect(tail).toBeEmpty();
    expect(await height()).toBe(originalHeight);
    await page.clock.runFor(100);
    await expect(tail).toHaveText('正在加载作品…');
    await expect(tail).toBeInViewport();
    await expect(cards).toHaveCount(30);
    expect(await height()).toBe(originalHeight);
  } finally {
    release();
  }
  await expect(cards).toHaveCount(60);
  await expect(tail).toHaveText('已显示全部作品');
  // Identical viewport coordinates also guard against a scroll jump on append.
  expect(await positions()).toEqual(before);
  expect(pages.filter((entry) => entry === 'illust/rank-2')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('back stops at discovery after returning to a directly opened work', async ({ page }) => {
  await galleryPage(page);
  await page.goto('/pic/41000');
  const back = page.getByRole('button', { name: '返回', exact: true });
  await page.locator('a[href="/pic/41300"]').first().click();
  await expect(page).toHaveURL('/pic/41300');
  await back.click();
  await expect(page).toHaveURL('/pic/41000');
  await back.click();
  await expect(page).toHaveURL('/');
});

test('blocked searches and autocomplete stay local and do not echo rejected terms', async ({ page }) => {
  const { pages, errors } = await galleryPage(page);
  const blocked = 'Ｒ\u115f１８';
  if ((page.viewportSize()?.width ?? 0) <= 940) await page.getByRole('button', { name: '打开搜索' }).click();
  const field = page.getByRole('combobox', { name: '搜索插画' });
  await field.fill(blocked);
  await expect(page.getByText('暂无建议，按回车搜索')).toBeVisible();
  await field.press('Enter');
  await expect(page.getByText('此内容不在本站的公开展示范围内。')).toBeVisible();
  await expect(page.locator('h1')).toHaveText('作品搜索');
  await expect(page.locator('header search input:not([readonly])')).toHaveValue('');
  expect(pages.filter((path) => path.includes('search'))).toEqual([]);
  expect(errors).toEqual([]);

  for (const path of ['/search/', '/usearch/']) {
    const result = await page.goto(path + 'R18');
    expect(result?.headers()['x-robots-tag']).toBe('noindex');
    expect(result?.headers()['cache-control']).toBe('private, no-store');
    await expect(page.getByText('此内容不在本站的公开展示范围内。')).toBeVisible();
    await expect(page).not.toHaveTitle(/R18/);
    await expect(page.locator('main')).not.toContainText('R18');
    await expect(page.locator('header search input:not([readonly])')).toHaveValue('');
  }
});

test('resubmitting a search requires a new decision and clears earlier results on denial', async ({
  page,
}) => {
  await galleryPage(page);
  let calls = 0;
  await page.route('**/v1/illust/search?**', (route) => {
    calls++;
    const gallery = { illusts: [art(455)], has_more: false };
    return route.fulfill({
      headers: { 'cache-control': 'private, no-store' },
      json: calls === 1 ? gallery : { ...gallery, error: 'moderation_unavailable' },
    });
  });
  await search(page, 'lakes');
  await expect(page.locator('article')).toHaveCount(1);
  const field = page.getByRole('combobox', { name: '搜索插画' }).filter({ visible: true });
  await expect(field).toHaveValue('lakes');
  await field.press('Enter');
  await expect(page.getByText('内容审核服务暂时不可用，请稍后重试。')).toBeVisible();
  await expect(page.locator('article')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('作品搜索');
  expect(calls).toBe(2);
});

test('artist search never shows a mandatory review result marked local-only', async ({ page }) => {
  await galleryPage(page);
  let calls = 0;
  await page.route('**/v1/user/search?**', (route) => {
    calls++;
    return route.fulfill({
      headers: { 'x-pixiviz-review': 'local-only' },
      json: { user_previews: [{ user: artist, illusts: [] }], has_more: false },
    });
  });
  await search(page, '内衣', true);
  await expect(page.getByText('内容审核服务暂时不可用，请稍后重试。')).toBeVisible();
  await expect(page.locator('article')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('画师搜索');
  expect(calls).toBe(1);
});

test('search, artwork pages, original viewer, folder, QR code and multipart ZIP', async ({
  page,
  isMobile,
}) => {
  const { errors } = await galleryPage(page);
  await search(page, '湖');
  await expect(page.locator('article')).toHaveCount(9);
  await page.getByRole('link', { name: '查看作品 湖上 71', exact: true }).click();
  const dialog = page.getByRole('dialog');
  if (isMobile) {
    await expect(page.locator('.stage .pager')).toBeHidden();
    await page.getByRole('navigation', { name: '作品分页' }).getByRole('button', { name: '第 2 页' }).click();
    await page.getByRole('button', { name: '放大查看作品' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.controls')).toBeHidden();
    await expect(dialog.locator('.close')).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/pic\/71$/);
  } else {
    await page.locator('.stage').hover();
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(page.getByText('2 / 3', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '放大查看作品' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.controls')).toHaveCSS('opacity', '0');
    await page.mouse.move(200, 200);
    await expect(dialog.locator('.controls')).toHaveCSS('opacity', '1');
    await dialog.getByRole('button', { name: '放大', exact: true }).click();
    await expect(dialog.getByText('150%')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByText('3 / 3')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  await page.getByRole('button', { name: '选择收藏夹' }).click();
  await page.getByLabel('新收藏夹名称').fill('水彩');
  await page.getByRole('button', { name: '新建并收藏' }).click();
  await expect(page.getByRole('button', { name: '取消收藏', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '分享作品' }).click();
  await expect(dialog.getByLabel('作品链接')).toHaveValue(/\/pic\/71\?page=3$/);
  await expect(dialog.locator('.qr svg,.qr canvas,.qr img').first()).toBeVisible();
  await dialog.getByRole('button', { name: '关闭' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '打包下载 ZIP' }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  const entries = unzipSync(readFileSync(await file.path()));
  expect(Object.keys(entries)).toHaveLength(3);
  await expect(page.getByRole('heading', { name: '相关作品' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  expect(errors).toEqual([]);
});

test('viewer eases small wheel deltas around the pointer and resets on page change', async ({
  page,
  isMobile,
}) => {
  await page.clock.install();
  const { errors } = await galleryPage(page);
  await search(page, '71');
  await page.getByRole('button', { name: '放大查看作品' }).click();
  const surface = page.locator('dialog .surface');
  const transform = () =>
    surface.locator('img').evaluate((img) => {
      const { a, e, f } = new DOMMatrixReadOnly(getComputedStyle(img).transform);
      return { scale: a, x: e, y: f };
    });
  await expect(surface.locator('img.loaded')).toBeVisible();
  // The suite starts with reduced motion, so keyboard zoom should be instantaneous.
  await page.keyboard.press('=');
  expect((await transform()).scale).toBe(1.5);
  await page.keyboard.press('0');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
  const { width, height } = (await surface.boundingBox())!;
  const wheel = { deltaY: -10, clientX: width / 2 + 40, clientY: height / 2 + 40 };
  await surface.dispatchEvent('wheel', wheel);
  await surface.dispatchEvent('wheel', wheel);
  await page.clock.runFor(48);
  const midway = await transform();
  await page.clock.runFor(200);
  const end = await transform();
  expect(midway.scale).toBeGreaterThan(1);
  expect(midway.scale).toBeLessThan(end.scale);
  expect(end.scale).toBeLessThan(1.1);
  expect(isMobile ? end.x : end.y).toBeCloseTo(40 * (1 - end.scale), 1);
  // Begin a drag while zoom is still interpolating. Only the pointer delta should be added.
  await page.mouse.move(width / 2, height / 2);
  await surface.dispatchEvent('wheel', { ...wheel, deltaY: -120 });
  await page.clock.runFor(32);
  await page.mouse.down();
  await page.clock.runFor(48);
  const before = await transform();
  await page.mouse.move(width / 2 + 20, height / 2 + 20);
  await page.mouse.up();
  await page.clock.runFor(200);
  const dragged = await transform();
  expect(dragged.scale).toBeCloseTo(before.scale);
  expect(isMobile ? dragged.x - before.x : dragged.y - before.y).toBeCloseTo(20, 1);
  await page.keyboard.press('=');
  await page.clock.runFor(48);
  expect((await transform()).scale).toBeGreaterThan(dragged.scale);
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(300);
  expect(await transform()).toEqual({ scale: 1, x: 0, y: 0 });
  expect(errors).toEqual([]);
});

test('artist search to profile and ranking filters', async ({ page }) => {
  const { errors } = await galleryPage(page);
  await search(page, '海', true);
  await expect(page.locator('article h2')).toHaveText(artist.name);
  await page.locator('article .identity').click();
  await expect(page.locator('h1')).toHaveText(artist.name);
  await expect(page.locator('article')).toHaveCount(3);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await page
    .getByRole('navigation', { name: '榜单类型' })
    .getByRole('link', { name: '周榜', exact: true })
    .click();
  await expect(page).toHaveURL(/mode=week/);
  expect(errors).toEqual([]);
});

test('Ugoira frames are decoded in a worker and export a real GIF', async ({ page }) => {
  const { errors } = await galleryPage(page);
  await search(page, '901');
  await page.getByRole('button', { name: '播放动图' }).click();
  await page.getByRole('button', { name: '暂停' }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 GIF' }).click();
  const file = await pending;
  expect(
    readFileSync(await file.path())
      .subarray(0, 6)
      .toString(),
  ).toMatch(/^GIF8[79]a$/);
  expect(errors).toEqual([]);
});

test('keyboard focus, theme changes and accessible home, login and detail', async ({ page, browserName }) => {
  const { errors } = await galleryPage(page);
  const scan = async (name: string) => {
    const audit = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const issues = audit.violations.map((v) => [
      v.id,
      v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary?.slice(0, 180)]),
    ]);
    expect.soft(issues, name).toEqual([]);
  };
  await page.getByRole('link', { name: 'Pixiviz 首页' }).click();
  await expect(page.locator('article')).toHaveCount(30);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('theme', 'dark');
  await expect(page.locator('h2')).toHaveCSS('color', 'rgb(244, 244, 247)');
  await scan('dark home');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('theme', 'light');
  await expect(page.locator('h2')).toHaveCSS('color', 'rgb(32, 33, 38)');
  await scan('light home');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByLabel('邮箱地址')).toBeVisible();
  await scan('login form');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('link', { name: /^查看作品 湖上 101，/ }).click();
  await expect(page.getByRole('heading', { name: '相关作品' })).toBeVisible();
  await scan('detail');
  expect(errors).toEqual([]);
});

test('a mobile download link selects the right page and places the action before long descriptions', async ({
  page,
  isMobile,
}) => {
  const { errors } = await galleryPage(page);
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/pic/72?mobileDownload=true&page=2';
    document.body.append(link);
    link.click();
    link.remove();
  });
  await expect(
    page.getByRole('navigation', { name: '作品分页' }).getByRole('button', { name: '第 2 页' }),
  ).toHaveAttribute('aria-current', 'page');
  if (!isMobile) await expect(page.getByText('2 / 3', { exact: true })).toBeVisible();
  await expect(page.getByText('当前为第 2 页，点按下方按钮保存原图。')).toBeVisible();
  const download = page.getByRole('button', { name: '下载当前页', exact: true });
  const more = page.getByRole('button', { name: '展开简介' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  if (isMobile) expect((await download.boundingBox())!.y).toBeLessThan((await more.boundingBox())!.y);
  await more.click();
  await expect(page.getByRole('button', { name: '收起简介' })).toHaveAttribute('aria-expanded', 'true');
  const transfer = page.waitForEvent('download');
  await download.click();
  expect((await transfer).suggestedFilename()).toMatch(/72-2\.png$/);
  expect(errors).toEqual([]);
});

test('related works fill the sidebar, continue from upstream page one and skip duplicates', async ({
  page,
  isMobile,
}) => {
  const { errors } = await galleryPage(page);
  const requests: string[] = [];
  await page.route('**/v1/illust/related?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const page = Number(params.get('page'));
    const local = params.has('local');
    requests.push(local ? 'local' : String(page));
    await route.fulfill({
      json: {
        illusts: [art(82), ...(page === 1 ? gallery(201, 6) : gallery(401, 18))],
        has_more: page === 1,
        local_only: local,
      },
    });
  });
  await search(page, '82');
  const related = page.getByRole('region', { name: '相关作品' });
  await expect(related.getByRole('heading', { name: '相关作品' })).toBeVisible();
  await expect(related.getByRole('button', { name: /组相关作品/ })).toHaveCount(0);
  if (isMobile) {
    await expect(related.locator('article')).toHaveCount(6);
    await related.locator('article').last().scrollIntoViewIfNeeded();
    await expect(related.locator('article')).toHaveCount(24);
    await page.setViewportSize({ width: 1200, height: 840 });
  } else {
    await expect(related.getByRole('link', { name: '湖上 401', exact: true })).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }
  await expect(related.locator('.tiles a[href="/pic/401"]')).toBeVisible();
  expect([9, 12, 15]).toContain(await related.locator('.tiles a').count());
  await expect(related.locator('a[href="/pic/82"]')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(related.locator('article')).toHaveCount(24);
  expect(requests).toEqual(['local', '1', '2']);
  expect(errors).toEqual([]);
});

test('desktop related works fit the artwork and stop even when the API offers more', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { errors } = await galleryPage(page);
  const pages: number[] = [];
  await page.route('**/v1/illust/related?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    pages.push(Number(params.get('page')));
    return route.fulfill({ json: { illusts: gallery(501, 36), has_more: true } });
  });
  await search(page, '82');
  const related = page.getByRole('region', { name: '相关作品' });
  const cards = related.locator('.tiles a');
  await expect(cards).toHaveCount(15);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(cards.last()).toBeInViewport();
  await expect(related.getByRole('button', { name: '加载更多' })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 460 });
  await expect(cards).toHaveCount(9);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(cards).toHaveCount(15);
  expect(pages).toEqual([1]);
  expect(errors).toEqual([]);
});

test('a sparse desktop sidebar retries in place and stops after two upstream pages', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 840 });
  const { errors } = await galleryPage(page);
  const pages: number[] = [];
  await page.route('**/v1/illust/related?**', async (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'));
    pages.push(number);
    if (pages.length === 2) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return route.fulfill({ json: { illusts: gallery(500 + number, 1), has_more: true } });
  });
  await search(page, '82');
  const related = page.getByRole('region', { name: '相关作品' });
  const retry = related.getByRole('button', { name: '重新加载' });
  await expect(retry).toBeVisible();
  await expect(related.locator('.tiles a')).toHaveCount(1);
  await retry.click();
  await expect(related.locator('.tiles a')).toHaveCount(2);
  await expect(related.getByRole('button')).toHaveCount(0);
  expect(pages).toEqual([1, 2, 2]);
  expect(errors).toEqual([]);
});

test('mobile related works load near the end and keep existing cards if the next batch fails', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await galleryPage(page);
  const pages: number[] = [];
  await page.route('**/v1/illust/related?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('id') !== '82') return route.fallback();
    const number = Number(params.get('page'));
    pages.push(number);
    if (pages.length === 2) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return route.fulfill({
      json: { illusts: number === 1 ? gallery(501, 36) : gallery(536, 4), has_more: number === 1 },
    });
  });
  await search(page, '82');
  const related = page.getByRole('region', { name: '相关作品' });
  const cards = related.locator('[data-art-id]');
  await expect(cards).toHaveCount(36);
  expect(pages).toEqual([1]);
  await expect(cards.last().locator('img')).toHaveCount(0);
  await cards.last().scrollIntoViewIfNeeded();
  await expect(related.locator('[data-art-id="536"] img.loaded')).toBeVisible();
  const retry = related.getByRole('button', { name: '重新加载' });
  await expect(retry).toBeVisible();
  await expect(cards).toHaveCount(36);
  await retry.click();
  await expect(cards).toHaveCount(39);
  const link = related.locator('a[href="/pic/539"]').first();
  await link.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => scrollY);
  await link.click();
  await expect(page).toHaveURL('/pic/539');
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page).toHaveURL('/pic/82');
  await expect(cards).toHaveCount(39);
  await expect(link).toBeInViewport();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(top, 0);
  expect(pages).toEqual([1, 2, 2]);
  expect(errors).toEqual([]);
});

test('a failed related request can retry and a genuinely empty list leads to the artist', async ({
  page,
}) => {
  const { errors } = await galleryPage(page);
  let calls = 0;
  await page.route('**/v1/illust/related?**', async (route) => {
    if (!calls++) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return route.fulfill({ json: { illusts: [art(93)], has_more: false } });
  });
  await search(page, '93');
  const related = page.getByRole('region', { name: '相关作品' });
  await expect(related.getByText('暂时无法连接内容服务，请稍后再试。')).toBeVisible();
  await related.getByRole('button', { name: '重新加载相关作品' }).click();
  await expect(related.getByText('暂无相关作品')).toBeVisible();
  await expect(related.locator('.empty')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(related.locator('[data-art-id]')).toHaveCount(0);
  await related.getByRole('link', { name: '看看画师的其他作品' }).click();
  await expect(page).toHaveURL('/artist/10093');
  expect(calls).toBe(2);
  expect(errors).toEqual([]);
});

test('custom filters, keyboard calendar and centred empty states', async ({ page }) => {
  const { errors } = await galleryPage(page);
  const viewport = page.viewportSize()!;
  const group = await page.locator('.empty .message').boundingBox();
  expect(Math.abs(group!.x + group!.width / 2 - viewport.width / 2)).toBeLessThan(4);
  expect(Math.abs(group!.y + group!.height / 2 - viewport.height / 2)).toBeLessThan(6);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '服务节点' }).click();
  const api = page.getByRole('combobox', { name: '作品数据' });
  await api.click();
  const list = page.getByRole('listbox', { name: '作品数据' });
  await expect(list).toBeVisible();
  await api.press('End');
  await api.press('Enter');
  await expect(api).toHaveValue('优先本站');
  await api.click();
  await api.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(api).toHaveValue('优先本站');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await search(page, '湖畔');
  const mode = page.getByRole('combobox', { name: '搜索范围' });
  await mode.click();
  await page.getByRole('option', { name: '完整标签' }).click();
  await expect(page).toHaveURL(/target=exact/);
  await expect(mode).toHaveValue('完整标签');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await expect(page.locator('select,input[type=date]')).toHaveCount(0);
  const open = page.getByRole('button', { name: '选择榜单日期' });
  await open.click();
  const panel = page.getByRole('dialog', { name: '榜单日历' });
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 8);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await expect(panel.locator('button[tabindex="0"]')).toBeFocused();
  const cursor = () => panel.locator('button[tabindex="0"]').getAttribute('data-date');
  const first = await cursor();
  await page.keyboard.press('PageUp');
  expect(await cursor()).not.toBe(first);
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await panel.getByRole('combobox', { name: '年份' }).click();
  await panel.getByRole('option', { name: '2007 年' }).click();
  await panel.getByRole('combobox', { name: '月份' }).click();
  await panel.getByRole('option', { name: '9 月', exact: true }).click();
  await expect(panel.getByRole('button', { name: '上个月' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '2007 年 9 月 9 日' })).toBeDisabled();
  await panel.getByRole('button', { name: '2007 年 9 月 10 日' }).click();
  await expect(page).toHaveURL(/date=2007-09-10/);
  await open.click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  const chosen = await cursor();
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp('date=' + chosen));
  expect(errors).toEqual([]);
});

test('back to top follows search, artist, ranking and related results without losing the list', async ({
  page,
}) => {
  const { errors } = await galleryPage(page, true);
  await search(page, '海');
  await expect(page.locator('article')).toHaveCount(18);
  await backToTop(page, 'keyboard');
  await page.getByRole('navigation', { name: '搜索类别' }).getByRole('link', { name: '画师' }).click();
  await expect(page.locator('article')).toHaveCount(16);
  await backToTop(page);
  await page.locator('article .identity').first().click();
  await expect(page.locator('h1')).toHaveText(artist.name);
  await expect(page.locator('article')).toHaveCount(18);
  await backToTop(page);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await expect(page.locator('article')).toHaveCount(30);
  await backToTop(page);
  await page.getByRole('link', { name: /^查看作品 湖上 101，/ }).click();
  await expect(page.locator('h1')).toHaveText('湖上 101');
  await expect(page.getByRole('heading', { name: '相关作品' })).toBeVisible();
  await backToTop(page);
  await expect(page.getByRole('button', { name: '返回', exact: true })).toBeInViewport({ ratio: 1 });
  expect(errors).toEqual([]);
});

test('directional and shared-element view transitions run cleanly across routes', async ({ page }) => {
  const { errors } = await galleryPage(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '发现' }).click();
  await expect(page.locator('article')).toHaveCount(30);
  await expect(page.locator('article .preview img.fade.loaded').first()).toHaveCSS('opacity', '1');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await expect(page.locator('h1')).toHaveText('排行榜');
  await page.getByRole('link', { name: /^查看作品 湖上 101，/ }).click();
  await expect(page.locator('h1')).toHaveText('湖上 101');
  await expect(page.locator('[style*="view-transition-name"]')).toHaveCount(0);
  await page.goBack();
  await expect(page.locator('h1')).toHaveText('排行榜');
  await expect(page.locator('[style*="view-transition-name"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('out-of-scope works are filtered from feeds and validated API responses hit local cache directly', async ({
  page,
}) => {
  const { pages, errors } = await galleryPage(page);
  await page.route('**/image/**102_p0**', (route) =>
    route.fulfill({ status: 403, json: { error: 'filtered', sensitive: true } }),
  );
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await expect(page.locator('article')).toHaveCount(29);
  await expect(page.getByRole('link', { name: /^查看作品 湖上 102，/ })).toHaveCount(0);
  const before = pages.filter((entry) => entry === 'illust/rank-1').length;
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '收藏夹' }).click();
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  await expect(page.locator('article')).toHaveCount(29);
  expect(pages.filter((entry) => entry === 'illust/rank-1').length).toBe(before);
  expect(errors).toEqual([]);
});

test('mobile tab switches commit the target tab shell immediately and cache slow cover recommendations without stalling', async ({
  page,
}) => {
  const { pages, errors } = await galleryPage(page);
  let releaseRank!: () => void;
  const holdRank = new Promise<void>((resolve) => (releaseRank = resolve));
  let holdNextRank = true;
  await page.route('**/v1/illust/rank?**', async (route) => {
    if (holdNextRank) {
      holdNextRank = false;
      await holdRank;
    }
    await route.fallback();
  });

  const nav = page.getByRole('navigation', { name: '主导航' });
  const rankTab = nav.getByRole('link', { name: '排行榜' });
  await rankTab.click();
  // Even while the first ranking request is still stalled, the tab switches immediately with a skeleton.
  await expect(page.locator('h1')).toHaveText('排行榜');
  await expect(rankTab).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.feed-skeleton')).toBeVisible();
  releaseRank();
  await expect(page.locator('article')).toHaveCount(30);

  let releaseRelated!: () => void;
  const holdRelated = new Promise<void>((resolve) => (releaseRelated = resolve));
  let holdNextRelated = true;
  await page.route('**/v1/illust/related?**', async (route) => {
    if (holdNextRelated) {
      holdNextRelated = false;
      await holdRelated;
    }
    await route.fallback();
  });

  await nav.getByRole('link', { name: '发现' }).click();
  // Home commits immediately from cached day ranking while recommendations are still in flight.
  await expect(page.locator('article')).toHaveCount(30);
  await expect(page.locator('h1')).toContainText('湖上 101');
  releaseRelated();
  // Background recommendation finishes, upgrades the featured cover and warms apiCache.
  await expect(page.locator('h1')).toContainText('湖上 401');
  const relatedCalls = pages.filter((entry) => entry === 'illust/related-1').length;

  await rankTab.click();
  await expect(page.locator('h1')).toHaveText('排行榜');
  await nav.getByRole('link', { name: '发现' }).click();
  await expect(page.locator('h1')).toContainText('湖上 401');
  expect(pages.filter((entry) => entry === 'illust/related-1').length).toBe(relatedCalls);
  expect(errors).toEqual([]);
});
