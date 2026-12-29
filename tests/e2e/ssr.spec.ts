import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('Worker HTML contains the current cover and complete masonry layout before hydration', async ({
  page,
}) => {
  const image = readFileSync('static/favicon.png');
  await page.route('**/image/**', (route) => route.fulfill({ body: image, contentType: 'image/png' }));
  const duplicates: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('.wasm')) duplicates.push(path);
  });
  await page.route('**/v1/**', (route) => {
    duplicates.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  const response = await page.goto('/');
  const html = await response!.text();
  expect(html.match(/<article\b/g)).toHaveLength(24);
  expect(html).toContain('湖上 42000');
  expect(html).not.toContain('暂时无法展示');
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('jindan:2:')));
  await expect(page.locator('h1')).toContainText('湖上 42000');
  await page.getByRole('button', { name: '下一幅' }).click();
  await expect(page.locator('h1')).toContainText('湖上 42001');
  expect(duplicates).toEqual([]);
  for (const [index, width] of [360, 680, 1000, 1360, 1820].entries()) {
    await page.setViewportSize({ width, height: 840 });
    const stats = await page.locator('.gallery').evaluate((el) => {
      const end = new Map<number, number>();
      const gaps: number[] = [];
      for (const article of el.querySelectorAll('article')) {
        const rect = article.getBoundingClientRect();
        const x = Math.round(rect.left);
        if (end.has(x)) gaps.push(rect.top - end.get(x)!);
        end.set(x, rect.bottom);
      }
      const header = document.querySelector<HTMLElement>('header.wrap')!;
      const r = header.getBoundingClientRect();
      const g = el.getBoundingClientRect();
      return {
        inset: Math.min(r.x, r.y, innerWidth - r.right),
        aligned: Math.max(Math.abs(r.left - g.left), Math.abs(r.right - g.right)),
        radius: parseFloat(getComputedStyle(header).borderRadius),
        shadow: getComputedStyle(header).boxShadow,
        columns: end.size,
        shortest: Math.min(...gaps),
        longest: Math.max(...gaps),
        overflow: Math.max(...end.values()) - el.getBoundingClientRect().bottom,
        scroll: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(stats.columns, JSON.stringify(stats)).toEqual(index + 2);
    expect(stats.shortest).toBeGreaterThan(15);
    expect(stats.longest).toBeLessThan(25);
    expect(stats.overflow).toBeLessThan(1);
    expect(stats.scroll).toBe(0);
    expect(stats.inset).toBeGreaterThanOrEqual(8);
    expect(stats.aligned).toBeLessThan(1);
    expect(stats.radius).toBeGreaterThanOrEqual(16);
    expect(stats.shadow).not.toBe('none');
  }
});

test('a cold first tap opens the login panel once, with raised buttons and native or fallback corners', async ({
  page,
  isMobile,
}) => {
  // The SSR toolbar can be painted before either the entry script or the
  // client filter arrives. Hold script loading until the user has tapped it.
  let resume!: () => void;
  const paused = new Promise<void>((done) => (resume = done));
  await page.route('**/_app/immutable/**/*.js', async (route) => {
    await paused;
    await route.continue();
  });
  let requests = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/account/')) requests++;
  });
  try {
    await page.goto('/collection', { waitUntil: 'commit' });
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page.locator('dialog')).toHaveCount(0);
  } finally {
    resume();
  }
  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveCount(1);
  const input = panel.getByLabel('邮箱地址');
  await input.fill('reader@example.org');
  const cta = panel.getByRole('button', { name: '获取验证码' });
  await expect(cta).toBeEnabled();
  // The iOS emulator advances between text fields on Tab. Direct a keyboard
  // event to the button there and check the same focus ring in every engine.
  if (isMobile) await cta.press('ArrowLeft');
  else await input.press('Tab');
  await expect(cta).toBeFocused();
  const properties = await cta.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      supports: CSS.supports('corner-shape', 'squircle'),
      corners: style.getPropertyValue('corner-shape'),
      radius: parseFloat(style.borderTopLeftRadius),
      shadow: style.boxShadow,
      clip: style.clipPath,
      outline: style.outlineStyle,
    };
  });
  expect(properties.radius).toBeGreaterThan(0);
  expect(properties.shadow).not.toBe('none');
  expect(properties.outline).toBe('solid');
  expect(properties.clip).toBe('none');
  if (properties.supports) expect(properties.corners).toMatch(/squircle|superellipse\(2\)/);
  else expect(properties.radius).toBe(14);
  expect(requests).toBe(0);
  await panel.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(panel).toHaveCount(0);
});

test('the description makes room for its toggle without moving the tags and adapts to resizing', async ({
  page,
}) => {
  const image = readFileSync('static/favicon.png');
  await page.route('**/image/**', (route) => route.fulfill({ body: image, contentType: 'image/png' }));
  await page.setViewportSize({ width: 360, height: 800 });
  let resume!: () => void;
  const paused = new Promise<void>((done) => (resume = done));
  await page.route('**/_app/immutable/**/*.js', async (route) => {
    await paused;
    await route.continue();
  });
  const tags = page.locator('.meta .tags');
  const offset = () =>
    tags.evaluate((el) => el.getBoundingClientRect().top - el.closest('.meta')!.getBoundingClientRect().top);
  let original = 0;
  try {
    await page.goto('/pic/41000', { waitUntil: 'commit' });
    // The shared Description CSS may arrive before the page CSS. Measuring
    // at that point compares unstyled title/actions with a hydrated layout.
    // document.fonts.ready can wait on the paused scripts in WebKit.
    await expect(tags).toBeVisible();
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')].every((link) => link.sheet),
    );
    await expect(page.locator('.description')).toHaveCSS('display', 'grid');
    await expect(tags).toHaveCSS('display', 'flex');
    original = await offset();
  } finally {
    resume();
  }
  const more = page.getByRole('button', { name: '展开简介' });
  await expect(more).toBeVisible();
  const control = await more.boundingBox();
  expect(control!.y + control!.height).toBeLessThan((await tags.boundingBox())!.y);
  expect(Math.abs((await offset()) - original)).toBeLessThan(1);
  await more.click();
  expect(await offset()).toBeGreaterThan(original + 50);
  await page.getByRole('button', { name: '收起简介' }).click();
  expect(Math.abs((await offset()) - original)).toBeLessThan(1);
  await page.setViewportSize({ width: 1520, height: 940 });
  await expect(more).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(more).toBeVisible();
});

test('the last thumbnail loads on approach without shifting its reserved slot', async ({ page }) => {
  const icon = readFileSync('static/favicon.png');
  const last = page.locator('article .preview').last();
  let requests = 0;
  await page.route('**/image/**', (route) => {
    if (route.request().url().includes('/41023_p0_')) requests++;
    return route.fulfill({ body: icon, contentType: 'image/png' });
  });
  await page.goto('/');
  await expect(page.locator('article')).toHaveCount(24);
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('jindan:2:')));
  await expect(last).not.toBeInViewport();
  const before = await last.boundingBox();
  expect(requests).toEqual(0);
  await last.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      last
        .locator('img')
        .evaluateAll((images) => images.some((img) => (img as HTMLImageElement).naturalWidth > 0)),
    )
    .toBe(true);
  expect(requests).toEqual(1);
  expect((await last.boundingBox())!.height).toBeCloseTo(before!.height, 0);
});

test.describe('without client scripts', () => {
  test.use({ javaScriptEnabled: false });
  test('all ranked cards still link to their artwork and render a thumbnail', async ({ page }) => {
    const icon = readFileSync('static/favicon.png');
    await page.route('**/image/**', (route) => route.fulfill({ body: icon, contentType: 'image/png' }));
    await page.goto('/');
    await expect(page.locator('article .preview img')).toHaveCount(24);
    await expect(page.locator('article .preview').last()).toHaveAttribute('href', '/pic/41023');
    await expect(page.locator('article .preview img').last()).toBeVisible();
  });
});
