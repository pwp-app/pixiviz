import { pwa } from './offline';
import { backToTop } from './back-to-top';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { AES } from 'crypto-es';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

async function legacy(page: Page, extra = 0) {
  await page.goto('/favicon.png');
  await page.evaluate(async (extra) => {
    const old = (id: number) => ({
      id,
      user: { id: 678, name: '小树' },
      title: '旧画集 ' + id,
      width: 1200,
      height: 900,
      image_urls: {},
      x_restrict: 0,
      _ctime: Math.floor(Date.now() / 1000),
    });
    const older = Array.from({ length: extra }, (_, i) => old(2000 + i));
    const request = indexedDB.open('level-js-pixiviz-data', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pixiviz-data');
    await new Promise<void>((resolve, reject) => {
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('pixiviz-data', 'readwrite');
        const store = tx.objectStore('pixiviz-data');
        const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(JSON.stringify(data)));
        store.put(
          encode({ 风景: [old(1171), { ...old(1172), x_restrict: 1 }, ...older] }),
          new TextEncoder().encode('user-collection'),
        );
        store.put(
          encode([old(1170), { ...old(1173), tags: ['R18'] }, ...older]),
          new TextEncoder().encode('user-history'),
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
  }, extra);
  await page.goto('/collection');
  await expect(page.getByText('旧画集 1171', { exact: true })).toBeVisible();
}

test('legacy Level.js import is safe, idempotent and keeps guest modifications after reload', async ({
  page,
}) => {
  await legacy(page);
  await expect(page.locator('article')).toHaveCount(1);
  await page.getByRole('combobox', { name: '选择收藏夹' }).click();
  await page.getByRole('option', { name: '风景' }).click();
  await page.getByLabel('筛选作品').fill('1172');
  await expect(page.getByText('没有匹配的作品')).toBeVisible();
  await page.getByLabel('筛选作品').fill('');
  await page.getByRole('button', { name: '取消收藏 旧画集 1171' }).click();
  await expect(page.locator('article')).toHaveCount(0);
  await page.goto('/history');
  await expect(page.locator('article')).toHaveCount(1);
  await page.getByRole('button', { name: '清空历史' }).click();
  await page.getByRole('button', { name: '确认清空' }).click();
  await expect(page.getByText('还没有浏览记录')).toBeVisible();
  await page.reload();
  await expect(page.getByText('还没有浏览记录')).toBeVisible();
  await page.goto('/collection');
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  expect(
    await page.evaluate(
      async () =>
        new Promise<number>((resolve) => {
          const db = indexedDB.open('level-js-pixiviz-data');
          db.onsuccess = () => {
            const count = db.result.transaction('pixiviz-data').objectStore('pixiviz-data').count();
            count.onsuccess = () => {
              resolve(count.result);
              db.result.close();
            };
          };
        }),
    ),
  ).toBe(2);
});

function mailFiles() {
  const directory = process.env.PIXIVIZ_TEST_MAIL;
  if (!directory || !directory.includes('pv-e2e-')) throw new Error('Run via npm run test:e2e');
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.includes('email-text') && file.endsWith('@example.com.txt'))
    .map((file) => join(directory, file));
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const option = (page: Page, name: string) =>
  page
    .getByRole('dialog')
    .getByRole('button')
    .filter({ has: page.getByText(name, { exact: true }) });
const historyChoice = (page: Page) => page.getByRole('checkbox', { name: '浏览历史', exact: true });
const favoritesChoice = (page: Page) => page.getByRole('checkbox', { name: '收藏和收藏夹', exact: true });

async function cloudState(page: Page) {
  const response = await page.request.get('/account/library', { headers: { 'x-pixiviz': '1' } });
  expect(response.status()).toBe(200);
  return response.json() as Promise<{ revision: number; library: string | null }>;
}

async function login(page: Page, email: string, mode: 'guest' | 'return' | 'pixland' | 'skip') {
  const snapshot = new Set(mailFiles());
  await page.getByRole('button', { name: '登录', exact: true }).click();
  if (mode === 'pixland') {
    await option(page, '迁移旧版 Pixland 记录').click();
    await expect(page.getByText(/先验证接收记录的邮箱/)).toBeVisible();
    await expect(page.getByLabel('旧版密码')).toHaveCount(0);
  }
  await page.getByLabel('邮箱地址').fill(email);
  const sent = page.waitForResponse((res) => res.url().endsWith('/account/code'));
  await page.getByRole('button', { name: '获取验证码' }).click();
  const delivery = await sent;
  expect(delivery.status()).toBe(200);
  const origin = new URL(page.url()).origin;
  expect(await delivery.request().headerValue('origin')).toBe(origin);
  const referer = await delivery.request().headerValue('referer');
  if (referer) expect(referer).toBe(origin + '/');
  const mail = () => mailFiles().find((file) => !snapshot.has(file));
  await expect.poll(() => !!mail()).toBe(true);
  const code = readFileSync(mail()!, 'utf8').match(/验证码为 (\d{6})/)?.[1];
  if (!code) throw new Error('No verification code in local simulated mail');
  await expect(page.getByRole('dialog').getByRole('checkbox')).toHaveCount(0);
  await page.getByLabel('六位验证码').fill(code);
  expect(await page.getByLabel('六位验证码').evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(
    true,
  );
  const verification = page.waitForResponse((r) => r.url().endsWith('/account/verify'));
  await page.getByRole('button', { name: '登录并同步' }).click();
  const verified = await verification;
  expect(verified.status()).toBe(200);
  expect((await verified.json()).created).toBe(mode !== 'return');
  if (mode === 'pixland') {
    await expect(page.getByRole('dialog', { name: '确认迁移内容' })).toBeVisible();
    return;
  }
  if (mode === 'guest' || mode === 'skip') {
    const panel = page.getByRole('dialog', { name: '带回你的旧记录' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(email);
    expect(await cloudState(page)).toMatchObject({ revision: 0, library: null });
    if (mode === 'skip') await button(page, '暂不迁移').click();
    else {
      await option(page, '此浏览器的记录').click();
      await expect(page.getByRole('dialog')).toContainText(email);
      await expect(historyChoice(page)).not.toBeChecked();
      await expect(favoritesChoice(page)).toBeChecked();
      await historyChoice(page).check();
      await expect(page.getByText(/新增 1 条历史/)).toBeVisible();
      expect((await cloudState(page)).revision).toBe(0);
      await button(page, '确认合并').click();
      await expect(page.getByText('已同步到邮箱账号')).toBeVisible();
      await button(page, '完成').click();
    }
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '我的账号' })).toBeVisible();
}

async function eraseFromSettings(page: Page, action: '注销账号' | '清空账号记录') {
  const files = new Set(mailFiles());
  await button(page, '我的账号').click();
  await button(page, '数据管理').click();
  await option(page, action).click();
  await expect(page.getByRole('dialog')).toContainText('无法撤销');
  const sent = page.waitForResponse((r) => r.url().endsWith('/account/erase-code'));
  await button(page, '发送' + action + '验证码').click();
  expect((await sent).status()).toBe(200);
  const mail = () => mailFiles().find((file) => !files.has(file));
  await expect.poll(() => !!mail()).toBe(true);
  const message = readFileSync(mail()!, 'utf8');
  expect(message.includes(action)).toBe(true);
  const code = message.match(/验证码为 (\d{6})/)?.[1];
  if (!code) throw new Error('Missing simulated verification code');
  await expect(button(page, '确认' + action)).toBeDisabled();
  await page.getByLabel('六位验证码').fill(code);
  const done = page.waitForResponse((r) => r.url().endsWith('/account/erase'));
  await button(page, '确认' + action).click();
  expect((await done).status()).toBe(200);
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('simulated email sign-in, two devices and encrypted guest merge with offline wipe and deletion', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(165000);
  const email = 'browser-' + randomUUID() + '@example.invalid';
  await legacy(page);
  const start = Date.now();
  await login(page, email, 'guest');
  await expect(page.getByRole('button', { name: '已同步' })).toBeVisible();
  const cloud = await page.request.get('/account/library', { headers: { 'x-pixiviz': '1' } });
  const state = await cloud.json();
  expect(state.revision).toBeGreaterThan(0);
  expect(state.library.includes('旧画集')).toBe(false);
  const cookies = await page.context().cookies();
  expect(cookies.some((c) => c.httpOnly && c.sameSite === 'Strict' && c.name === 'pixiviz-dev')).toBe(true);
  await page.goto('/history');
  // Exhaust the fast retry loop, then lose the response to a successful
  // write. Neither case should require a click or a duplicate upload.
  let attempts = 0;
  await page.route('**/account/library', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    if (++attempts <= 3) return route.fulfill({ status: 409, json: { error: 'revision_conflict' } });
    const committed = await route.fetch();
    expect(committed.status()).toBe(200);
    return route.fulfill({ status: 503, json: { error: 'sync_unavailable' } });
  });
  await page.getByRole('button', { name: '收藏 旧画集 1170', exact: true }).click();
  await expect(page.getByRole('button', { name: '取消收藏 旧画集 1170' })).toBeVisible();
  await expect(button(page, '已同步')).toBeVisible({ timeout: 20000 });
  expect(attempts).toBe(4);
  expect((await cloudState(page)).revision).toBe(state.revision + 1);
  await page.unroute('**/account/library');
  const device = await browser.newContext({ baseURL, locale: 'zh-CN', serviceWorkers: 'block' });
  try {
    const other = await device.newPage();
    await other.goto('/collection');
    await expect(other.getByText('还没有收藏作品')).toBeVisible();
    // Wait for the actual issuance cooldown, without bypassing the server's
    // rate limit or extracting another device's session.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, start + 62000 - Date.now())));
    await login(other, email, 'return');
    await expect(other.locator('article')).toHaveCount(2);
    // Hold a real stale PUT until another session commits independent
    // changes and re-saves the same work. The older remove must lose.
    const blocked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route('**/account/library', async (route) => {
      if (route.request().method() === 'PUT') {
        blocked.resolve();
        await release.promise;
      }
      await route.continue();
    });
    await button(page, '取消收藏 旧画集 1170').click();
    await blocked.promise;
    await other.getByRole('button', { name: '取消收藏 旧画集 1171' }).click();
    await expect(other.locator('article')).toHaveCount(1);
    await expect(other.getByRole('button', { name: '已同步' })).toBeVisible();
    await other.goto('/history');
    await button(other, '取消收藏 旧画集 1170').click();
    await button(other, '收藏 旧画集 1170').click();
    await expect(button(other, '取消收藏 旧画集 1170')).toBeVisible();
    await expect(button(other, '已同步')).toBeVisible();
    const stale = page.waitForResponse((r) => r.url().endsWith('/account/library') && r.status() === 409);
    release.resolve();
    await stale;
    await expect(button(page, '取消收藏 旧画集 1170')).toBeVisible();
    await expect(button(page, '已同步')).toBeVisible();
    await page.unroute('**/account/library');
    await page.goto('/collection');
    await expect(page.locator('article')).toHaveCount(1);
    await expect(page.getByText('旧画集 1170', { exact: true })).toBeVisible();

    // Revisit the same work on B after deleting it offline on A. Reconnect
    // without navigating or clicking sync and inspect the actual history.
    async function visit(reader: Page) {
      // The D1 detail is synthetic. A real image denial would withdraw the
      // fixture before the second device could visit it.
      await reader.route('**/image/**', (route) => route.fulfill({ path: 'static/favicon.png' }));
      const upload = reader.waitForResponse(
        (r) => r.url().endsWith('/account/library') && r.request().method() === 'PUT',
      );
      await reader.goto('/pic/41000', { waitUntil: 'domcontentloaded' });
      await expect(reader.getByRole('heading', { name: '湖上 41000' })).toBeVisible();
      expect((await upload).status()).toBe(200);
    }
    await visit(page);
    await page.goto('/history');
    const removeView = button(page, '移除 湖上 41000');
    await expect(removeView).toBeVisible();
    await expect(button(page, '已同步')).toBeVisible();
    await page.context().setOffline(true);
    await removeView.click();
    await expect(removeView).toHaveCount(0);
    await visit(other);
    await page.context().setOffline(false);
    await expect(removeView).toBeVisible();
    await expect(button(page, '已同步')).toBeVisible();
    await other.goto('/collection');
    await expect(other.locator('article')).toHaveCount(1);
    await expect(button(other, '已同步')).toBeVisible();
    await expect(button(page, '取消收藏 旧画集 1170')).toBeVisible();
    await page.context().setOffline(true);
    await expect(page.getByText(/当前离线，已保存/)).toBeVisible();
    await button(page, '取消收藏 旧画集 1170').click();
    await button(page, '收藏 旧画集 1170').click();
    await eraseFromSettings(other, '清空账号记录');
    await expect(other.getByText('还没有收藏作品')).toBeVisible();
    const cleared = await cloudState(other);
    expect(cleared.library).toBeNull();
    await page.context().setOffline(false);
    await expect(page.getByText('还没有浏览记录')).toBeVisible();
    await page.goto('/collection');
    await expect(page.getByText('还没有收藏作品')).toBeVisible();
    expect((await cloudState(page)).revision).toBe(cleared.revision);
    await eraseFromSettings(other, '注销账号');
    await expect(button(other, '登录')).toBeVisible();
    await page.reload();
    await expect(button(page, '登录')).toBeVisible();
    await expect(page.getByText('旧画集 1171', { exact: true })).toBeVisible();
    const loggedOut = await page.request.get('/account/library', { headers: { 'x-pixiviz': '1' } });
    expect(loggedOut.status()).toBe(401);
  } finally {
    await device.close();
  }
});

// Generated credentials and an isolated origin route. These tests never
// contact a Pixland server or open a developer's browser profile.
function legacyFixture() {
  const username = 'test-reader';
  const password = randomUUID();
  let enhanced: string = password;
  for (let i = 0; i < 16; i++) enhanced = createHash('sha256').update(enhanced).digest('hex');
  const first = createHmac('sha256', 'pixland')
    .update(username + '_' + enhanced)
    .digest('hex');
  const userKey = createHmac('sha1', 'pixland').update(first).digest('hex');
  const payload = {
    username,
    history: [
      { i: 171, t: 1650000070 },
      { i: 173, t: 1650000060 },
      { i: 174, t: 1650000001 },
    ],
    collection: {
      旅行: [
        { i: 170, t: 1650000071 },
        { i: 172, t: 1650000072 },
      ],
    },
    picData: {
      170: { title: '旧收藏 170', x_restrict: 0 },
      171: { title: '旧历史 171', x_restrict: 0 },
      172: { title: '不可导入的收藏', x_restrict: 1 },
      173: { title: '不可导入的历史', tags: [{ name: 'R18' }] },
      174: { title: '清空前的历史', x_restrict: 0 },
    },
    lastHistoryClear: 1650000003,
  };
  const cipher = AES.encrypt(JSON.stringify(payload), enhanced).toString();
  return { username, password, payload, cipher, saved: { username, userKey, password: enhanced } };
}

const oldHost = 'https://worker.pixland.pwp.app';
async function legacyRoute(page: Page, fixture: ReturnType<typeof legacyFixture>) {
  const calls = { reads: 0, writes: 0, status: 200 };
  await page.route(oldHost + '/**', async (route) => {
    calls.reads++;
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.postData()).toBeNull();
    expect(req.url() === oldHost + '/userData/' + fixture.saved.userKey).toBe(true);
    const origin = new URL(page.url()).origin;
    expect(await req.headerValue('referer')).toBe(origin + '/');
    expect(await req.headerValue('origin')).toBe(origin);
    expect(await req.headerValue('cookie')).toBeNull();
    return route.fulfill({
      status: calls.status,
      contentType: 'text/plain',
      headers: { 'access-control-allow-origin': '*' },
      body: calls.status === 200 ? fixture.cipher : '',
    });
  });
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/account/library' && req.method() === 'PUT') calls.writes++;
  });
  return calls;
}

async function openImport(page: Page) {
  await button(page, '设置').click();
  await button(page, '导入与备份').click();
}

test('saved Pixland login is opt-in, previews only safe records and retries the encrypted write', async ({
  page,
}) => {
  const fixture = legacyFixture();
  const calls = await legacyRoute(page, fixture);
  await page.goto('/favicon.png');
  await page.evaluate(
    (saved) => localStorage.setItem('pixland-storage', JSON.stringify(saved)),
    fixture.saved,
  );
  await page.goto('/collection?query=private#folder');
  const email = 'saved-' + randomUUID() + '@example.invalid';
  await login(page, email, 'pixland');
  await expect(page.getByRole('dialog')).toContainText(email);
  expect(calls.reads).toBe(1);
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('Pixland ' + fixture.username);
  const audit = await new AxeBuilder({ page }).include('dialog').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await expect(panel).toContainText('1 件作品');
  await expect(panel).toContainText('1 条记录');
  expect(calls.reads).toBe(1);
  await expect(historyChoice(page)).not.toBeChecked();
  await expect(favoritesChoice(page)).toBeChecked();
  expect((await cloudState(page)).revision).toBe(0);
  await button(page, '关闭').click();
  await expect(page.locator('article')).toHaveCount(0);
  expect(calls.writes).toBe(0);
  await button(page, '我的账号').click();
  await option(page, '迁移旧版 Pixland 记录').click();
  await expect(button(page, '确认合并')).toBeEnabled();
  let unavailable = true;
  await page.route('**/account/library', (route) => {
    if (unavailable && route.request().method() === 'PUT') {
      unavailable = false;
      return route.fulfill({ status: 503, json: { error: 'sync_unavailable' } });
    }
    return route.continue();
  });
  await button(page, '确认合并').click();
  await expect(page.getByText('已保存在本机，等待同步')).toBeVisible();
  await expect(panel).toContainText('1 件收藏，0 条浏览记录');
  expect((await cloudState(page)).revision).toBe(0);
  await button(page, '重试同步').click();
  await expect(page.getByText('已同步到邮箱账号')).toBeVisible();
  expect((await cloudState(page)).revision).toBe(1);
  await button(page, '继续从其他来源导入').click();
  await option(page, '旧版 Pixland 账号').click();
  await expect(page.getByRole('dialog', { name: '确认迁移内容' })).toBeVisible();
  await button(page, '使用其他用户名').click();
  await page.getByLabel('旧版用户名').fill(' ' + fixture.username + ' ');
  await page.getByLabel('旧版密码').fill(' ' + fixture.password + ' ');
  await button(page, '读取记录').click();
  await expect(button(page, '确认合并')).toBeDisabled();
  await expect(page.getByText('所选内容没有新记录可合并。')).toBeVisible();
  await favoritesChoice(page).uncheck();
  await historyChoice(page).check();
  await expect(panel).toContainText('新增 1 条历史');
  await button(page, '确认合并').click();
  await expect(page.getByText('已同步到邮箱账号')).toBeVisible();
  await button(page, '完成').click();
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByText('旧收藏 170', { exact: true })).toBeVisible();
  await page.goto('/history');
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByText('旧历史 171', { exact: true })).toBeVisible();
  expect((await cloudState(page)).revision).toBe(2);
  expect(calls.reads).toBe(4);
  expect(
    await page.evaluate(
      async (values) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('pixiviz-v2');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const serialized = await new Promise<string>((resolve, reject) => {
          const req = db.transaction('profile').objectStore('profile').get('current');
          req.onsuccess = () => resolve(JSON.stringify(req.result));
          req.onerror = () => reject(req.error);
        });
        db.close();
        return values.every((value) => !serialized.includes(value));
      },
      [fixture.username, fixture.password, fixture.saved.password, fixture.saved.userKey],
    ),
  ).toBe(true);
});

test('a large account import can be narrowed to selected folders before sync', async ({ page }) => {
  await page.goto('/collection');
  await login(page, 'choose-' + randomUUID() + '@example.invalid', 'skip');
  await openImport(page);
  await option(page, '备份文件').click();
  const large = Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [
      '图集' + (i + 1),
      Array.from({ length: 500 }, (_, j) => ({
        id: 1 + i * 500 + j,
        title: '远山'.repeat(75),
        x_restrict: 0,
      })),
    ]),
  );
  const folders = { ...large, 初雪: [{ id: 6001, title: '冬天的第一场雪', x_restrict: 0 }] };
  await page.getByLabel('选择备份文件', { exact: true }).setInputFiles({
    name: 'folders.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 2, history: [], cleared: 0, folders })),
  });
  await button(page, '读取记录').click();
  await expect(page.getByText(/合并后会超过账号同步容量/)).toBeVisible();
  await expect(button(page, '确认合并')).toBeDisabled();
  await button(page, '选择').click();
  await favoritesChoice(page).uncheck();
  await page.getByRole('checkbox', { name: /初雪/ }).check();
  await expect(favoritesChoice(page)).toBeChecked({ indeterminate: true });
  await expect(page.getByText(/已选择 1 个收藏夹/)).toBeVisible();
  await button(page, '收起').click();
  await expect(button(page, '确认合并')).toBeEnabled();
  expect((await cloudState(page)).revision).toBe(0);
  await button(page, '确认合并').click();
  await expect(page.getByText('已同步到邮箱账号')).toBeVisible();
  await button(page, '完成').click();
  await page.reload();
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByText('冬天的第一场雪', { exact: true })).toBeVisible();
  expect((await cloudState(page)).revision).toBe(1);
});

test('skip leaves guest data separate and a logout in another tab invalidates the review', async ({
  page,
}) => {
  const fixture = legacyFixture();
  const calls = await legacyRoute(page, fixture);
  calls.status = 503;
  await legacy(page);
  await page.evaluate(
    (saved) => localStorage.setItem('pixland-storage', JSON.stringify(saved)),
    fixture.saved,
  );
  await login(page, 'skip-on-a-shared-device-' + randomUUID() + '@example.invalid', 'skip');
  await button(page, '设置').click();
  expect(await page.getByRole('dialog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await button(page, '关闭').click();
  expect(calls.reads).toBe(0);
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  await button(page, '我的账号').click();
  await option(page, '迁移旧版 Pixland 记录').click();
  await expect(page.getByRole('alert')).toContainText('暂时无法连接 Pixland');
  await expect(button(page, '读取已登录的 Pixland')).toBeEnabled();
  await expect(page.getByLabel('旧版密码')).toHaveCount(0);
  expect(calls.reads).toBe(1);
  await option(page, '此浏览器的记录').click();
  await expect(historyChoice(page)).not.toBeChecked();
  await expect(button(page, '确认合并')).toBeEnabled();
  expect((await cloudState(page)).revision).toBe(0);
  const other = await page.context().newPage();
  await other.goto('/collection');
  await button(other, '我的账号').click();
  await button(other, '退出登录').click();
  await expect(other.getByText('旧画集 1171', { exact: true })).toBeVisible();
  await other.close();
  await expect(page.getByRole('dialog', { name: '账号已更改' })).toBeVisible();
  await expect(button(page, '确认合并')).toHaveCount(0);
  await button(page, '关闭导入页').click();
  await expect(page.locator('article')).toHaveCount(1);
});

test('invalid saved sessions stay local, and a late Pixland response cannot reopen a dismissed review', async ({
  page,
}) => {
  const fixture = legacyFixture();
  let reads = 0;
  let finish!: () => void;
  const delay = new Promise<void>((release) => (finish = release));
  await page.route(oldHost + '/**', async (route) => {
    reads++;
    await delay;
    await route.fulfill({
      status: 200,
      contentType: 'text/plain',
      headers: { 'access-control-allow-origin': '*' },
      body: fixture.cipher,
    });
  });
  await page.goto('/favicon.png');
  await page.evaluate(
    (saved) => localStorage.setItem('pixland-storage', JSON.stringify({ ...saved, username: 'wrong-owner' })),
    fixture.saved,
  );
  await page.goto('/collection');
  await openImport(page);
  await option(page, '旧版 Pixland 账号').click();
  await expect(page.getByRole('alert')).toContainText('登录信息不完整');
  expect(reads).toBe(0);
  await page.getByLabel('旧版用户名').fill(fixture.username);
  await page.getByLabel('旧版密码').fill(fixture.password);
  try {
    await button(page, '读取记录').click();
    await expect.poll(() => reads).toBe(1);
    await button(page, '返回').click();
    await expect(option(page, '备份文件')).toBeVisible();
  } finally {
    finish();
  }
  await button(page, '关闭').click();
  await button(page, '设置').click();
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await button(page, '关闭').click();
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  expect(reads).toBe(1);
});

const currentBackup = {
  name: 'pixiviz-2026-01-01.json',
  mimeType: 'application/json',
  buffer: Buffer.from(
    JSON.stringify({
      version: 2,
      cleared: 0,
      history: [{ id: 171, title: '旧历史 171', at: 1650000070000, x_restrict: 0 }],
      folders: {
        旅行: [
          { id: 170, title: '旧收藏 170', at: 1650000070000, x_restrict: 0 },
          { id: 172, title: '受限作品', x_restrict: 1 },
        ],
      },
    }),
  ),
};

test('file import rejects both old formats and accepts current backups without signing in', async ({
  page,
}) => {
  const fixture = legacyFixture();
  const calls = await legacyRoute(page, fixture);
  calls.status = 404;
  await page.goto('/collection');
  await openImport(page);
  await option(page, '旧版 Pixland 账号').click();
  await page.getByLabel('旧版用户名').fill(fixture.username);
  await page.getByLabel('旧版密码').fill(fixture.password);
  await button(page, '读取记录').click();
  await expect(page.getByRole('alert')).toContainText('未找到旧记录');
  await expect(page.getByLabel('旧版密码')).toHaveValue('');
  await button(page, '改用备份文件').click();
  await page
    .getByLabel('选择备份文件', { exact: true })
    .setInputFiles({ name: 'pixland.txt', mimeType: 'text/plain', buffer: Buffer.from(fixture.cipher) });
  await expect(page.getByLabel('旧版密码')).toHaveCount(0);
  await button(page, '读取记录').click();
  await expect(page.getByRole('alert')).toContainText('仅支持新版');
  await page.getByLabel('选择备份文件', { exact: true }).setInputFiles({
    name: 'legacy.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture.payload)),
  });
  await button(page, '读取记录').click();
  await expect(page.getByRole('alert')).toContainText('仅支持新版');
  await page.getByLabel('选择备份文件', { exact: true }).setInputFiles(currentBackup);
  await button(page, '读取记录').click();
  await expect(page.getByRole('dialog')).toContainText('仅当前浏览器');
  await historyChoice(page).check();
  await button(page, '确认合并').click();
  await expect(page.getByRole('dialog')).toContainText('1 件收藏，1 条浏览记录');
  await button(page, '完成').click();
  await page.reload();
  await expect(page.getByText('旧收藏 170', { exact: true })).toBeVisible();
  expect(calls.writes).toBe(0);
  expect(calls.reads).toBe(1);
});

pwa(
  'offline library and startup, private and dynamic requests excluded from cache',
  async ({ page, disconnect }) => {
    await legacy(page);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
      await fetch('/account/library', { headers: { 'x-pixiviz': '1' } });
      await fetch('/v1/ping');
      await fetch('/jdc');
      await fetch('/announcements');
      await fetch('/admin');
    });
    const paths = await page.evaluate(async () => {
      const entries = await Promise.all(
        (await caches.keys()).map(async (n) => (await caches.open(n)).keys()),
      );
      return entries.flat().map((r) => new URL(r.url).pathname);
    });
    expect(paths).toContain('/shell');
    for (const path of ['/', '/history', '/collection', '/about', '/privacy', '/tos', '/offline']) {
      expect(paths).not.toContain(path);
    }
    const shell = await page.evaluate(async () => (await caches.match('/shell'))?.text());
    expect(shell).toBeTruthy();
    expect(shell).not.toMatch(/data-sveltekit-fetched|node_ids|<main/);
    // Rust moderation now travels in the cached JS chunk. Offline access
    // below must still validate records without a separate Wasm request.
    expect(paths.some((p) => p.endsWith('.wasm'))).toBe(false);
    expect(paths.some((p) => /^\/(account|v1|jdc|image|pic|announcements|admin)\b/.test(p))).toBe(false);
    await disconnect();
    await page.goto('/history');
    await expect(page.getByText('旧画集 1170', { exact: true })).toBeVisible();
    await page.goto('/');
    await expect(page).toHaveURL(/\/offline$/);
    await page.locator('main').getByRole('link', { name: '收藏夹' }).click();
    await expect(page.getByText('旧画集 1171', { exact: true })).toBeVisible();
  },
);

pwa('offline PWA restores a current JSON backup without the server', async ({ page, disconnect }) => {
  await page.goto('/history');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await disconnect();
  await page.reload();
  await expect(page.getByText('还没有浏览记录')).toBeVisible();
  await button(page, '迁移记录或导入备份').click();
  await option(page, '备份文件').click();
  await page.getByLabel('选择备份文件', { exact: true }).setInputFiles(currentBackup);
  await button(page, '读取记录').click();
  await expect(historyChoice(page)).not.toBeChecked();
  await historyChoice(page).check();
  await button(page, '确认合并').click();
  await expect(page.getByText('已保存到当前浏览器')).toBeVisible();
  await button(page, '完成').click();
  await page.reload();
  await expect(page.getByText('旧历史 171', { exact: true })).toBeVisible();
  await expect(page.locator('article')).toHaveCount(1);
  await page.goto('/collection');
  await expect(page.getByText('旧收藏 170', { exact: true })).toBeVisible();
  await expect(page.locator('article')).toHaveCount(1);
});

test('local erasure respects the separate opt-in for old records and saved login', async ({ page }) => {
  await legacy(page);
  await page.evaluate(() => localStorage.setItem('pixland-storage', 'synthetic-only'));
  const clear = async (alsoLegacy: boolean) => {
    await button(page, '设置').click();
    await button(page, '数据管理').click();
    await option(page, '清空本机访客记录').click();
    const box = page.getByRole('checkbox', { name: /同时移除旧版/ });
    await expect(box).not.toBeChecked();
    if (alsoLegacy) await box.check();
    await button(page, '确认清空访客记录').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('还没有收藏作品')).toBeVisible();
    const state = await page.evaluate(async () => {
      const count = await new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('level-js-pixiviz-data');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const n = req.result.transaction('pixiviz-data').objectStore('pixiviz-data').count();
          n.onsuccess = () => {
            req.result.close();
            resolve(n.result);
          };
        };
      });
      return { count, login: !!localStorage.getItem('pixland-storage') };
    });
    expect(state).toEqual({ count: alsoLegacy ? 0 : 2, login: !alsoLegacy });
  };
  await clear(false);
  await clear(true);
  await page.goto('/history');
  await expect(page.getByText('还没有浏览记录')).toBeVisible();
});

test('D1 operator manages draft, publication, changes and removal in a nonblocking inbox', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(65000);
  page.setDefaultTimeout(12000);
  const anon = await page.request.get('/admin');
  expect(anon.status()).toBe(403);
  expect(anon.headers()['cache-control']).toContain('no-store');
  await page.goto('/collection');
  await button(page, '设置').click();
  await expect(page.getByRole('link', { name: /管理面板/ })).toHaveCount(0);
  await button(page, '关闭').click();
  const email = 'editor-' + randomUUID() + '@example.invalid';
  await login(page, email, 'skip');
  const assign = (role: 'user' | 'admin') => {
    // Only the local, isolated ...003 binding. Exercise the same operator SQL
    // as a real deployment, without role flags or shortcuts in the product.
    execFileSync(
      process.execPath,
      [
        'scripts/local-d1.mjs',
        '--test',
        '--sql',
        "UPDATE accounts SET role='" + role + "' WHERE email='" + email + "'",
      ],
      { stdio: 'pipe', timeout: 15000 },
    );
  };
  expect((await page.request.get('/admin')).status()).toBe(403);
  assign('admin');
  await page.reload();
  await expect(button(page, '我的账号')).toBeVisible();
  await button(page, '设置').click();
  await page.getByRole('link', { name: /管理面板/ }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: '公告管理' })).toBeVisible();
  await expect(page.getByLabel('标题', { exact: true })).toBeEditable();
  const title = '本站调整了同步时间';
  const content = '请在周日前同步你的收藏夹。\n<img src=x onerror=alert(1)>';
  await page.getByLabel('标题', { exact: true }).fill(title);
  await page.getByLabel('正文', { exact: true }).fill(content);
  await page.getByLabel('署名或补充说明').fill('站点维护组');
  const period = page.getByRole('combobox', { name: '显示期限' });
  await period.click();
  await page.getByRole('option', { name: '7 天后自动下架' }).click();
  const command = async (text: string) => {
    const sent = page.waitForResponse((r) => r.url().endsWith('/account/announcements'));
    await button(page, text).click();
    const res = await sent;
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toContain('no-store');
    return (await res.json()).posts;
  };
  const all = async () => (await (await page.request.get('/announcements')).json()).announcements;
  const edit = async (name: string) => page.locator('.entry').filter({ hasText: name }).click();
  const [draft] = await command('保存草稿');
  expect(draft.published).toBe(false);
  expect(draft.expires).toBeGreaterThan(Date.now() + 6 * 86400000);
  expect(await all()).toEqual([]);
  const context = await browser.newContext({
    baseURL,
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: page.viewportSize(),
    reducedMotion: 'reduce',
  });
  try {
    const reader = await context.newPage();
    reader.setDefaultTimeout(12000);
    await reader.clock.install();
    await reader.goto('/history');
    await expect(reader.getByText('还没有浏览记录')).toBeVisible();
    await expect(button(reader, '未读公告')).toHaveCount(0);
    await edit(title);
    await command('发布公告');
    expect((await all())[0].content).toBe(content);
    const update = reader.waitForResponse((r) => r.url().endsWith('/announcements'));
    await reader.clock.fastForward(185000);
    await update;
    await expect(button(reader, '未读公告')).toBeVisible();
    await expect(reader.getByRole('dialog')).toHaveCount(0);
    await button(reader, '未读公告').click();
    const inbox = reader.getByRole('dialog', { name: '站点公告' });
    await expect(inbox).toBeVisible();
    expect((await inbox.boundingBox())!.height).toBeLessThan(reader.viewportSize()!.height * 0.72);
    await inbox.getByRole('button', { name: new RegExp(title) }).click();
    await expect(inbox).toContainText('请在周日前');
    await expect(inbox.locator('img')).toHaveCount(0);
    await expect(button(reader, '未读公告')).toHaveCount(0);
    await reader.keyboard.press('Escape');
    await expect(inbox).toHaveCount(0);
    await reader.reload();
    await expect(button(reader, '站点公告')).toBeVisible();
    await edit(title);
    await page.getByLabel('标题', { exact: true }).fill('编辑过的公告');
    await command('更新公告');
    await reader.clock.fastForward(185000);
    await button(reader, '未读公告').click();
    await expect(inbox).toContainText('编辑过的公告');
    await button(reader, '全部标为已读').click();
    await reader.getByRole('heading', { name: '还没有浏览记录' }).click();
    await expect(inbox).toHaveCount(0);
    await edit('编辑过的公告');
    await command('下架并转为草稿');
    expect(await all()).toEqual([]);
    await edit('编辑过的公告');
    await button(page, '删除公告').click();
    await expect(page.getByRole('alert')).toContainText('永久删除');
    expect(await command('确认删除')).toEqual([]);
    await reader.clock.fastForward(185000);
    await expect(button(reader, '站点公告')).toHaveCount(0);
    await button(reader, '设置').click();
    await reader.getByRole('button', { name: /站点公告/ }).click();
    await expect(inbox).toContainText('目前没有新公告');
    await expect(reader.locator('dialog:modal')).toHaveCount(0);
    assign('user');
    await expect((await page.request.get('/admin')).status()).toBe(403);
    const forbidden = page.waitForResponse((r) => r.url().endsWith('/account/announcements'));
    await button(page, '重新加载公告').click();
    expect((await forbidden).status()).toBe(403);
    await expect(page.getByText('管理面板不可用')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a real backup restores both lists, while an open preview cannot undo a wipe in a different tab', async ({
  page,
}) => {
  await legacy(page);
  await button(page, '设置').click();
  await button(page, '数据管理').click();
  const downloaded = page.waitForEvent('download');
  await button(page, '先导出当前记录').click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^pixiviz-\d{4}-\d\d-\d\d\.json$/);
  const contents = readFileSync(await file.path());
  const value = JSON.parse(contents.toString());
  expect(Object.keys(value).sort()).toEqual(['cleared', 'folders', 'history', 'version']);
  expect(value.version).toBe(2);
  expect(value.folders.风景).toHaveLength(1);
  expect(value.history).toHaveLength(1);
  const other = await page.context().newPage();
  await other.goto('/collection');
  await openImport(other);
  await option(other, '备份文件').click();
  await other.getByLabel('选择备份文件', { exact: true }).setInputFiles(currentBackup);
  await button(other, '读取记录').click();
  await expect(button(other, '确认合并')).toBeEnabled();
  await option(page, '清空本机访客记录').click();
  await button(page, '确认清空访客记录').click();
  await expect(page.getByText('还没有收藏作品')).toBeVisible();
  await expect(other.getByRole('dialog', { name: '记录已清空' })).toBeVisible();
  await expect(button(other, '确认合并')).toHaveCount(0);
  await other.close();
  await openImport(page);
  await option(page, '备份文件').click();
  await page.getByLabel('选择备份文件', { exact: true }).setInputFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/json',
    buffer: contents,
  });
  await button(page, '读取记录').click();
  await historyChoice(page).check();
  await button(page, '确认合并').click();
  await button(page, '完成').click();
  await expect(page.getByText('旧画集 1171', { exact: true })).toBeVisible();
  await page.goto('/history');
  await expect(page.getByText('旧画集 1170', { exact: true })).toBeVisible();
});

test('back to top is reachable on collections and history', async ({ page }) => {
  await legacy(page, 24);
  await expect(page.locator('article')).toHaveCount(25);
  await backToTop(page);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '历史' }).click();
  await expect(page.getByRole('heading', { name: /浏览历史/ })).toBeVisible();
  await expect(page.locator('article')).toHaveCount(25);
  await backToTop(page);
});

test('large collections render progressively on tab switch while filtering the full library', async ({
  page,
}) => {
  await legacy(page, 90);
  await expect(page.getByText('91 件作品')).toBeVisible();
  await expect(page.locator('article')).toHaveCount(36);
  await page.getByLabel('筛选作品').fill('2089');
  await expect(page.locator('article')).toHaveCount(1);
  await expect(page.getByText('旧画集 2089', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.locator('article')).toHaveCount(36);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator('article')).toHaveCount(84);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator('article')).toHaveCount(91);
});
