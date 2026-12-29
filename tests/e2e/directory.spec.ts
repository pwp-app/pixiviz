import { pwa } from './offline';
import { test, expect } from '@playwright/test';
import { publicDirectory } from '../../src/lib/directory';

test('D1 publishes a projected directory and protects private routes', async ({ request }) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  const previous = await request.get('/manifest.json');
  expect(await previous.json()).toEqual(await manifest.json());
  const result = await request.get('/jdc');
  expect(result.status()).toBe(200);
  expect(result.headers()['access-control-allow-origin']).toBe('*');
  const { data } = await result.json();
  expect(data).toMatchObject({ app: 'pixiviz', schema: 2, revision: 12, settings: { registration: true } });
  expect(data.expiresAt).toBeGreaterThan(Date.now());
  expect(JSON.stringify(data)).not.toContain('private-field');
  const legacy = await request.post('/jdc', { data: {} });
  expect((await legacy.json()).data.replacement.enabled).toBe(false);
  const history = await request.get('/history');
  expect(history.headers()['cache-control']).toContain('no-store');
  expect(history.headers()['referrer-policy']).toBe('no-referrer');
  const html = await history.text();
  expect(html).not.toContain('private-field');
  const policy = history.headers()['content-security-policy'];
  const script = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('script-src '));
  expect(script).toContain("'self'");
  expect(script).toContain("'wasm-unsafe-eval'");
  expect(script).not.toMatch(/'unsafe-(?:inline|eval)'/);
  const nonce = script?.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(html).toContain('nonce="' + nonce + '"');
  expect((await request.get('/history')).headers()['content-security-policy']).not.toContain(
    "'nonce-" + nonce + "'",
  );
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("worker-src 'self'");
  const share = await request.get('/open?url=https%3A%2F%2Fnotpixiv.test%2Fabc%3Fx%3D1234', {
    maxRedirects: 0,
  });
  expect(share.status()).toBe(303);
  expect(share.headers().location).toBe('/');
  const link = await request.get('/open?text=hello%20https%3A%2F%2Fwww.pixiv.net%2Fartworks%2F12345', {
    maxRedirects: 0,
  });
  expect(link.headers().location).toBe('/pic/12345');
});

test('a newer trusted directory shows migration without redirecting or forwarding parameters', async ({
  page,
}) => {
  const destination = 'https://new.example.org';
  const data = publicDirectory({ sites: [destination] }, 14);
  await page.route('**/jdc', (route) => route.fulfill({ json: { code: 0, data } }));
  await page.goto('/collection?temp=ignored#test');
  const link = page.getByRole('link', { name: '访问 new.example.org' });
  await expect(link).toHaveAttribute('href', destination + '/collection');
  await expect(link).toHaveAttribute('rel', 'noreferrer');
  await expect(page).toHaveURL(/\/collection\?temp=ignored/);
  await page.getByRole('button', { name: '稍后', exact: true }).click();
  await expect(link).toHaveCount(0);
  await page.unroute('**/jdc');
  await page.route('**/jdc', (route) => route.abort());
  await page.reload();
  await expect(link).toHaveAttribute('href', destination + '/collection');
});

test('external API nodes are rechecked and a moderation denial stops failover', async ({ page }) => {
  const data = publicDirectory({ services: { api: ['https://node.example.org'] } }, 18);
  await page.route('**/jdc', (route) => route.fulfill({ json: { code: 0, data } }));
  let external = 0,
    local = 0;
  await page.route('**/v1/**', (route) => {
    if (new URL(route.request().url()).origin === 'https://node.example.org') {
      external++;
      return route.fulfill({
        status: 403,
        json: { error: 'filtered' },
        headers: { 'access-control-allow-origin': '*' },
      });
    }
    local++;
    return route.fulfill({ json: { illusts: [], has_more: false } });
  });
  await page.goto('/collection');
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('jindan:2:')));
  await page.locator('a[href="/rank"]').first().click();
  await expect(page.getByText('此内容不在本站的公开展示范围内。')).toBeVisible();
  expect(external).toBeGreaterThan(0);
  expect(local).toBe(0);
});

pwa(
  'migrate an offline deep link without disclosing searches and retire only known Workbox entries',
  async ({ page, context, disconnect }) => {
    // Keep a same-origin tab alive, as during an upgrade. WebKit's ephemeral
    // context may discard response bodies when its last document navigates.
    const previousTab = await context.newPage();
    await previousTab.goto('/favicon.png');
    await previousTab.evaluate(async () => {
      const legacy = await caches.open('api-return');
      await legacy.put('https://pixiviz-api-jp.pwp.link/v1/illust/rank', new Response('legacy'));
      await legacy.put('https://example.org/other', new Response('other'));
      const previews = await caches.open('pic-master');
      await previews.put('https://pixiv-image.pwp.link/c/480x960/img-master/old.jpg', new Response('legacy'));
    });
    const next = 'https://replacement.example.org';
    const data = publicDirectory({ sites: [next] }, 656);
    await page.route('**/jdc', (route) => route.fulfill({ json: { code: 0, data } }));
    await page.goto('/collection');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const move = page.getByRole('link', { name: '访问 replacement.example.org' });
    await expect(move).toHaveAttribute('href', next + '/collection');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const cache = await caches.open('api-return');
          return {
            kept: (await cache.keys()).map((key) => key.url),
            hasPreviews: await caches.has('pic-master'),
          };
        }),
      )
      .toEqual({ kept: ['https://example.org/other'], hasPreviews: false });
    await previousTab.close();
    await page.unroute('**/jdc');
    await disconnect();
    await page.goto('/pic/54321?private=do-not-copy');
    await expect(page).toHaveURL(/\/offline\?from=%2Fpic%2F54321$/i);
    await expect(move).toHaveAttribute('href', next + '/pic/54321');
    await expect(page.getByRole('link', { name: '重新连接' })).toHaveAttribute('href', '/pic/54321');
    await page.goto('/search/never-copy?private=ignored');
    await expect(page).toHaveURL(/\/offline$/);
    await expect(move).toHaveAttribute('href', next + '/');
    await expect(page.getByRole('link', { name: '重新连接' })).toHaveAttribute('href', '/');
  },
);

pwa(
  'upgrade a classic installation on the same URL only after accepting the prompt',
  async ({ page, context, origin, disconnect }) => {
    origin.legacyWorker(true);
    const installed = await context.newPage();
    await installed.goto('/favicon.png');
    await installed.evaluate(async () => {
      await navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' });
      await navigator.serviceWorker.ready;
    });
    await installed.waitForFunction(() => !!navigator.serviceWorker.controller);
    origin.legacyWorker(false);
    await page.goto('/collection');
    const update = page.getByRole('button', { name: '刷新更新' });
    await expect(update).toBeVisible();
    await expect(page.getByText('还没有收藏作品')).toBeVisible();
    const state = () =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return [registration?.active?.state, registration?.waiting?.state || 'none'];
      });
    await expect.poll(state).toEqual(['activated', 'installed']);
    // Another tab must retire the prompt but keep an unfinished form when
    // this tab accepts the update.
    await installed.goto('/history');
    const backgroundPrompt = installed.getByText('刷新更新', { exact: true });
    await expect(backgroundPrompt).toBeVisible();
    await installed.getByRole('button', { name: '登录', exact: true }).click();
    await installed.getByLabel('邮箱地址').fill('pending@example.org');
    const reloaded = page.waitForEvent('load');
    await update.click();
    await reloaded;
    await expect.poll(state).toEqual(['activated', 'none']);
    await expect(update).toHaveCount(0);
    await expect(backgroundPrompt).toHaveCount(0, { timeout: 3000 });
    await expect(installed.getByLabel('邮箱地址')).toHaveValue('pending@example.org');
    await installed.close();
    await disconnect();
    await page.goto('/history');
    await expect(page.getByText('还没有浏览记录')).toBeVisible();
  },
);

test('a failed refresh retains live notices, expires old ones and recovers when online', async ({ page }) => {
  await page.clock.install();
  const older = { id: 'static', title: '旧目录公告', content: '原有公告继续显示', expires: 0 };
  const data = publicDirectory({ settings: { announcements: [older, older] } }, 190);
  const limited = {
    id: 'post:test:1',
    title: '定时消息',
    content: '限时公告',
    expires: Date.now() + 260_000,
  };
  const next = { id: 'post:test:2', title: '恢复通知', content: '服务已恢复', expires: 0 };
  let reads = 0;
  await page.route('**/jdc', (route) => route.fulfill({ json: { code: 0, data } }));
  await page.route('**/announcements', (route) => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: { error: 'notices_unavailable' } });
    return route.fulfill({ json: { announcements: [reads === 1 ? limited : next] } });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const inbox = page.getByRole('dialog', { name: '站点公告' });
  await page.goto('/history');
  await button('未读公告').click();
  await expect(inbox.getByText(older.title, { exact: true })).toHaveCount(1);
  await expect(inbox).toContainText(limited.title);
  await button('关闭公告').click();
  await page.clock.fastForward(80_000);
  expect(reads).toBe(1);

  const refresh = page.waitForResponse((response) => response.url().endsWith('/announcements'));
  await page.clock.fastForward(120_000);
  expect((await refresh).status()).toBe(503);
  await button('未读公告').click();
  await expect(inbox).toContainText('暂时无法更新公告');
  await expect(inbox).toContainText(limited.title);
  await page.clock.fastForward(80_000);
  await expect(inbox).not.toContainText(limited.title);
  await expect(inbox).toContainText(older.title);
  await button('全部标为已读').click();
  await button('关闭公告').click();
  await expect(button('站点公告')).toBeVisible();

  await page.context().setOffline(true);
  await expect(page.getByText(/当前离线，已保存/)).toBeVisible();
  await page.clock.fastForward(190_000);
  expect(reads).toBe(2);
  await page.context().setOffline(false);
  await expect(button('未读公告')).toBeVisible();
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await button('未读公告').click();
  await expect(inbox).toContainText(next.title);
  expect(reads).toBe(3);
});
