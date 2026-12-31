import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { once } from 'node:events';
import { createServer } from 'node:https';
import { publicDirectory } from '../../src/lib/directory';
import { art } from '../fixtures';
import { pwa } from './offline';

// Use an actual HTTPS origin because WebKit does not route worker fetches
// through page.route(). Keep the disposable certificate in this process.
let key: Buffer | undefined;
function certificate() {
  return (key ??= execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      '-',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  ));
}
type Mirror = { url: string; respond: RequestListener };
const recovery = pwa.extend<{ mirror: Mirror }>({
  mirror: async ({}, use) => {
    const pem = certificate();
    const server = createServer({ key: pem, cert: pem }, (req, res) => mirror.respond(req, res));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No mirror port');
    const mirror: Mirror = {
      url: 'https://127.0.0.1:' + address.port,
      respond: (_, res) => res.writeHead(404).end(),
    };
    try {
      await use(mirror);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
});

recovery.use({
  ignoreHTTPSErrors: true,
  launchOptions: async ({ browserName }, use) => {
    if (browserName !== 'chromium') return use({});
    // Chromium's SW network process doesn't use the page's TLS exception.
    const spki = new X509Certificate(certificate()).publicKey.export({ type: 'spki', format: 'der' });
    const pin = createHash('sha256').update(spki).digest('base64');
    await use({ args: ['--ignore-certificate-errors-spki-list=' + pin] });
  },
});

async function install(page: Page) {
  await page.goto('/history');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

recovery(
  'controlled SSR stays intact, then a failed deep link starts once with JinDan and no server data',
  async ({ page, origin, mirror }) => {
    origin.directoryMirror(mirror.url);
    let directory = publicDirectory({ services: { api: [mirror.url] } }, 87);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      document.addEventListener('pixiviz:mounted', () => {
        const el = document.documentElement;
        el.dataset.mounts = String(Number(el.dataset.mounts || 0) + 1);
      });
    });
    await install(page);
    const normal = await page.goto('/rank');
    expect(await normal!.text()).toContain('湖上 41000');
    await expect(page.locator('html')).toHaveAttribute('data-mounts', '1');
    await expect(page.locator('meta[name="pixiviz-recovery"]')).toHaveCount(0);
    await origin.stop();
    const requests: string[] = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));
    const api: string[] = [];
    mirror.respond = (req, res) => {
      api.push(req.url!);
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      if (req.url === '/jdc') return res.end(JSON.stringify({ code: 0, data: directory }));
      res.end(
        JSON.stringify(
          req.url!.includes('/detail')
            ? {
                illust: art(Number(new URL(req.url!, mirror.url).searchParams.get('id')), {
                  title: '镜像作品',
                }),
              }
            : { illusts: [], has_more: false },
        ),
      );
    };
    const response = await page.goto('/pic/41000?page=1&private=ignored');
    expect(response!.status()).toBe(200);
    const html = await response!.text();
    expect(html).toContain('pixiviz-recovery');
    expect(html).not.toMatch(/data-sveltekit-fetched|node_ids|<main|private=ignored/);
    await expect(page.locator('html')).toHaveAttribute('data-mounts', '1');
    await expect(page).toHaveTitle(/镜像作品/);
    await expect(page).toHaveURL('/pic/41000?page=1&private=ignored');
    expect(api.filter((path) => path === '/jdc')).toHaveLength(1);
    expect(api.filter((path) => path.includes('/detail'))).toEqual(['/v1/illust/detail?id=41000']);
    expect(requests.filter((path) => /__data\.json|^\/boot/.test(path))).toEqual([]);
    // Still newer than the initial SW installation, but older than the first
    // discovery. The window must apply its cache floor before the next load.
    directory = publicDirectory({ services: { api: ['https://obsolete.invalid'] } }, 86);
    await page.goto('/pic/41001');
    await expect(page.locator('html')).toHaveAttribute('data-mounts', '1');
    expect(api).toContain('/v1/illust/detail?id=41001');
    expect(api.filter((path) => path === '/jdc')).toHaveLength(2);
    expect(errors).toEqual([]);
  },
);

pwa(
  'an SSR-only outage uses cached CSR with the same-origin API and then resumes SSR',
  async ({ page, origin }) => {
    let failed = true;
    let directoryDown = false;
    const seen: string[] = [];
    origin.intercept((path, res) => {
      seen.push(path);
      if (
        !failed ||
        (!['/rank', '/collection', '/pic/41000'].includes(path) && !(directoryDown && path === '/jdc'))
      )
        return false;
      res.writeHead(503).end();
      return true;
    });
    await install(page);
    seen.length = 0;
    const rank = await page.goto('/rank');
    expect(await rank!.text()).toContain('pixiviz-recovery');
    await expect(page.locator('article')).toHaveCount(24);
    expect(seen.some((path) => path.startsWith('/v1/illust/rank'))).toBe(true);
    directoryDown = true;
    const detail = await page.goto('/pic/41000');
    expect(await detail!.text()).toContain('pixiviz-recovery');
    await expect(page.locator('article.detail')).toBeVisible();
    expect(seen.some((path) => path.startsWith('/v1/illust/detail'))).toBe(true);
    const collection = await page.goto('/collection');
    expect(await collection!.text()).toContain('pixiviz-recovery');
    await expect(page.getByText('还没有收藏作品')).toBeVisible();
    expect(seen.filter((path) => /__data\.json|^\/boot|^\/shell/.test(path))).toEqual([]);
    failed = false;
    const healthy = await page.goto('/rank');
    expect(await healthy!.text()).toContain('湖上 41000');
    await expect(page.locator('meta[name="pixiviz-recovery"]')).toHaveCount(0);
  },
);

pwa('refusals, private paths and obsolete directories cannot activate recovery', async ({ page, origin }) => {
  await install(page);
  await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('jindan:2:')));
  let discoveries = 0;
  origin.intercept((path, res) => {
    if (path === '/jdc') {
      discoveries++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          data: publicDirectory({ services: { api: ['https://obsolete.invalid'] } }, 11),
        }),
      );
    } else if (path === '/rank') res.writeHead(403).end('Denied');
    else if (/^\/(?:admin|search|pic)/.test(path)) res.writeHead(503).end();
    else return false;
    return true;
  });
  expect((await page.goto('/rank'))!.status()).toBe(403);
  await expect(page.locator('body')).toContainText('Denied');
  expect(discoveries).toBe(0);
  for (const path of ['/admin', '/search/private?ignored', '/pic/41000?ignored']) {
    await page.goto(path);
    await expect(page).toHaveURL(path.includes('pic') ? '/offline?from=%2Fpic%2F41000' : '/offline');
    await expect(page.getByRole('heading', { name: '暂时无法连接' })).toBeVisible();
    const boot = await page.locator('meta[name="pixiviz-recovery"]').getAttribute('content');
    expect(JSON.parse(decodeURIComponent(boot!)).directory.services.api).toEqual([]);
  }
  expect(discoveries).toBeGreaterThan(0);
});

recovery(
  'a missing entry is restored only from the exact release and SSR resumes on the next load',
  async ({ page, origin, context, mirror }) => {
    await install(page);
    const entry = await page.evaluate(async () => {
      const cache = await caches.open((await caches.keys()).find((name) => name.includes('-shell-'))!);
      const key = (await cache.keys()).find((key) => key.url.includes('/entry/start.'))!;
      const js = await (await cache.match(key, { ignoreVary: true }))!.text();
      await cache.delete(key, { ignoreVary: true });
      return { path: new URL(key.url).pathname, js };
    });
    let corrupt = true;
    let newBuild = true;
    const seen: unknown[] = [];
    mirror.respond = (req, res) => {
      seen.push([req.url, req.headers.cookie, req.headers.referer]);
      res.writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' });
      res.end(corrupt ? '!' + entry.js.slice(1) : entry.js);
    };
    await context.addCookies([{ url: mirror.url, name: 'secret', value: 'do-not-forward' }]);
    const data = publicDirectory({ services: { assets: [mirror.url] } }, 81);
    origin.intercept((path, res) => {
      if (newBuild && path === '/rank') {
        res
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-pixiviz-build': 'next' })
          .end('<p>新版本</p>');
      } else if (path === '/jdc') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data }));
      } else if (path === entry.path || (corrupt && path === '/rank')) res.writeHead(503).end();
      else return false;
      return true;
    });
    await page.goto('/rank');
    await expect(page.locator('body')).toHaveText('新版本');
    expect(seen).toEqual([]);
    newBuild = false;
    await page.goto('/rank');
    await expect(page).toHaveURL('/offline?from=%2Frank');
    expect(seen).toEqual([[entry.path, undefined, undefined]]);
    expect(await page.evaluate(async (path) => !!(await caches.match(path)), entry.path)).toBe(false);

    corrupt = false;
    const recovered = await page.goto('/rank?private=ignored');
    expect(await recovered!.text()).toContain('pixiviz-recovery');
    await expect(page.locator('article')).toHaveCount(24);
    expect(seen).toEqual(Array(2).fill([entry.path, undefined, undefined]));
    expect(await page.evaluate(async (path) => (await caches.match(path))?.text(), entry.path)).toBe(
      entry.js,
    );
    const healthy = await page.reload();
    expect(await healthy!.text()).toContain('湖上 41000');
    await expect(page.locator('meta[name="pixiviz-recovery"]')).toHaveCount(0);
    expect(seen).toHaveLength(2);
  },
);
