import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { Miniflare, Response as EdgeResponse } from 'miniflare';
import { art } from '../tests/fixtures';
import { migrate, site } from '../tests/workers/runtime';

// Real SSR bundle, temporary D1, reproducible upstream. Wall time includes
// workerd IPC and storage I/O and must not be treated as Workers CPU time.
const config = site();
config.env = {
  ASSETS: config.env!.ASSETS,
  DB: { type: 'd1', name: 'benchmark' },
  PIXIV_MODE: { type: 'text', value: 'web' },
  API_STORAGE: { type: 'text', value: 'd1' },
  API_SNAPSHOT_DAILY_LIMIT: { type: 'text', value: 'auto' },
  DECISION_MODE: { type: 'text', value: 'off' },
};
const works = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) =>
    art(start + i, {
      width: 1600,
      tags: ['雲', '星空', '春日', '風景', '湖畔', '雪原', '夕陽', '水彩'].map((tag) => ({
        name: tag + ' ' + i,
      })),
    }),
  );
const ranked = works(730001, 50);
const related = works(740001, 30);
const runtime = new Miniflare({
  cf: false,
  enableDevRegistry: false,
  workers: [
    {
      config,
      dev: {
        outboundService: {
          type: 'fetcher',
          async handler(request) {
            const path = new URL(request.url).pathname;
            if (path === '/ranking.php') {
              await delay(30);
              return EdgeResponse.json({ date: '20261210', contents: ranked });
            }
            if (path.endsWith('/recommend/init')) {
              await delay(300);
              return EdgeResponse.json({ body: { illusts: related } });
            }
            return new EdgeResponse(null, { status: 404 });
          },
        },
      },
    },
  ],
});

async function request(path: string) {
  const start = performance.now();
  const response = await runtime.dispatchFetch('https://gallery.test' + path);
  const headersMs = performance.now() - start;
  assert.equal(response.status, 200);
  const body = await response.text();
  return { body, headersMs, elapsedMs: performance.now() - start };
}

try {
  const address = await runtime.ready;
  await migrate(runtime, false);
  await request('/v1/ping');
  const cold = await request('/');
  assert.ok(cold.body.includes(ranked[0].title));
  console.log('Empty D1, 30 ms ranking and 300 ms recommendations', {
    headersMs: Math.round(cold.headersMs),
    htmlBytes: Buffer.byteLength(cold.body),
  });
  await delay(500);
  const warm = await request('/');
  assert.ok(warm.body.includes(related[0].title));
  for (const path of ['/v1/illust/rank?mode=day', '/']) {
    const times: number[] = [];
    for (let i = 0; i < 30; i++) times.push((await request(path)).elapsedMs);
    times.sort((a, b) => a - b);
    console.log('Warm', path, {
      samples: times.length,
      medianMs: +((times[14] + times[15]) / 2).toFixed(2),
      p90Ms: +times[26].toFixed(2),
    });
  }
  const browser = await chromium.launch();
  try {
    const icon = readFileSync('static/favicon.png');
    for (const [width, height] of [
      [390, 844],
      [1360, 960],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' });
      let images = 0;
      await page.route('**/image/**', (route) => {
        images++;
        return route.fulfill({ body: icon, contentType: 'image/png' });
      });
      await page.goto(address.href, { waitUntil: 'networkidle' });
      assert.equal(await page.locator('article').count(), ranked.length);
      const jsBytes = await page.evaluate(() =>
        (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
          .filter((entry) => new URL(entry.name).pathname.endsWith('.js'))
          .reduce((sum, entry) => sum + entry.decodedBodySize, 0),
      );
      assert.ok(jsBytes > 0);
      console.log('Chromium, initial viewport', { width, height, jsBytes, images });
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await runtime.dispose();
}
