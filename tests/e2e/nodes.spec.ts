import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { publicDirectory } from '../../src/lib/directory';
import { art } from '../fixtures';

const first = 'https://first.example.org';
const second = 'https://second.example.org';
const cors = { 'access-control-allow-origin': '*' };
const image = readFileSync('static/favicon.png');
type Reply = Parameters<Route['fulfill']>[0];

async function openGallery(page: Page, api: string[], images: string[], rank?: (url: URL) => Reply) {
  const data = publicDirectory({ services: { api, images, downloads: images } }, 185);
  const probes: string[] = [];
  const finished: string[] = [];
  const requests: URL[] = [];
  const isProbe = (url: URL) => ['/v1/ping', '/image/health'].includes(url.pathname);
  page.on('requestfinished', (request) => {
    if (isProbe(new URL(request.url()))) finished.push(request.url());
  });
  await page.route('**/jdc', (route) => route.fulfill({ json: { code: 0, data } }));
  await page.route(/\/(?:v1|image)\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (isProbe(url)) {
      probes.push(url.href);
      expect(request.method()).toBe('GET');
      const headers = await request.allHeaders();
      for (const key of ['authorization', 'cookie', 'referer']) expect(headers[key]).toBeUndefined();
      const ping = url.pathname === '/v1/ping';
      // Opposite latency profiles on the same origins keep the two rankings independent.
      if (url.origin === (ping ? first : second)) await delay(350);
      return route.fulfill({
        headers: cors,
        json: ping ? { pong: 1 } : { ok: true, service: 'image-proxy' },
      });
    }
    requests.push(url);
    if (url.pathname.startsWith('/image/')) {
      return route.fulfill({ headers: cors, body: image, contentType: 'image/png' });
    }
    if (url.pathname === '/v1/illust/detail') {
      return route.fulfill({ headers: cors, json: { illust: art(Number(url.searchParams.get('id'))) } });
    }
    if (url.pathname === '/v1/illust/related') {
      return route.fulfill({ headers: cors, json: { illusts: [], has_more: false } });
    }
    expect(url.pathname).toBe('/v1/illust/rank');
    const response = rank?.(url) ?? { json: { illusts: [art(301)], has_more: false } };
    return route.fulfill({ headers: cors, ...response });
  });
  // Start on a local page. All subsequent navigations exercise the live client directory.
  await page.goto('/collection');
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('jindan:2:')));
  const expected = [
    ...(api.length > 1 ? api.map((origin) => origin + '/v1/ping') : []),
    ...(images.length > 1 ? images.map((origin) => origin + '/image/health') : []),
  ].sort();
  if (expected.length) await expect.poll(() => [...finished].sort()).toEqual(expected);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '排行榜' }).click();
  const rankings = () =>
    requests.filter((url) => url.pathname === '/v1/illust/rank').map((url) => url.origin);
  return { requests, rankings, probes, expected };
}

async function switchRanking(page: Page, name: string) {
  const link = page.getByRole('navigation', { name: '榜单类型' }).getByRole('link', { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}

test('automatic selection measures API and image nodes separately and shares image probes with downloads', async ({
  page,
}) => {
  const { requests, rankings, probes, expected } = await openGallery(page, [first, second], [second, first]);
  const card = page.getByRole('link', { name: /^查看作品 湖上 301/ });
  await expect
    .poll(() => card.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  expect(rankings()).toEqual([second]);
  expect(requests.filter((url) => url.pathname.startsWith('/image/')).map((url) => url.origin)).toEqual([
    first,
  ]);
  await card.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('湖上 301');
  expect(requests.find((url) => url.pathname === '/v1/illust/detail')?.origin).toBe(second);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载原图', exact: true }).click();
  expect((await download).suggestedFilename()).toContain('301');
  expect(
    requests.filter((url) => url.pathname.startsWith('/image/img-original/')).map((url) => url.origin),
  ).toEqual([first]);
  expect(probes.sort()).toEqual(expected);
});

test('a failed automatic node yields to a healthy peer for this request and the next one', async ({
  page,
}) => {
  const { rankings } = await openGallery(page, [first, second], [], (url) =>
    url.origin === second ? { status: 503, json: { error: 'upstream_unavailable' } } : undefined,
  );
  await expect(page.locator('article')).toHaveCount(1);
  expect(rankings()).toEqual([second, first]);
  await switchRanking(page, '周榜');
  await expect(page.locator('article')).toHaveCount(1);
  expect(rankings()).toEqual([second, first, first]);
});

test('explicit denials stop at the selected node even with a non-JSON response', async ({ page }) => {
  const replies: Record<string, Reply> = {
    day: { status: 403, json: { error: 'filtered' } },
    week: { status: 403, body: '<h1>Denied</h1>', contentType: 'text/html' },
    month: { status: 429, json: { error: 'rate_limited' } },
    day_male: { status: 503, json: { error: 'moderation_unavailable' } },
    day_female: { status: 503, json: { error: 'authorization_expired' } },
  };
  const { rankings } = await openGallery(page, [first, second], [], (url) =>
    url.origin === second ? replies[url.searchParams.get('mode') || 'day'] : undefined,
  );
  await expect(page.getByText('此内容不在本站的公开展示范围内。')).toBeVisible();
  for (const name of ['周榜', '月榜', '男性热门', '女性热门']) {
    await switchRanking(page, name);
    await expect(page.getByRole('heading', { name: '暂时无法展示' })).toBeVisible();
  }
  expect(rankings()).toEqual(Array(5).fill(second));
});

test('single nodes need no probes and a manual local preference applies to the next navigation', async ({
  page,
}) => {
  const { rankings, probes } = await openGallery(page, [first], [second], (url) =>
    url.origin !== first && url.searchParams.get('mode') === 'month'
      ? { status: 502, json: { error: 'upstream_unavailable' } }
      : undefined,
  );
  const local = new URL(page.url()).origin;
  await expect(page.locator('article')).toHaveCount(1);
  expect(rankings()).toEqual([first]);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '服务节点' }).click();
  const api = page.getByRole('combobox', { name: '作品数据' });
  await api.click();
  await page.getByRole('option', { name: '优先本站' }).click();
  await expect(api).toHaveValue('优先本站');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await switchRanking(page, '周榜');
  expect(rankings()).toEqual([first, local]);
  await switchRanking(page, '月榜');
  await expect(page.locator('article')).toHaveCount(1);
  expect(rankings()).toEqual([first, local, local, first]);
  expect(probes).toEqual([]);
});
