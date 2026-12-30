import { strict as assert } from 'node:assert';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { parseDirectory } from '#jindan';
import { decodeSettings } from '../src/lib/directory';
import { install } from '../core/safety/filter';
import { restorePublic } from '../core/pixiv/public';
import { imagePath } from '../core/images';
import type { Route, Responses } from '../core/contracts';

// Opt-in probe against the running application. No cookie, operator token or
// sample credentials are sent. A ranking changes and can be fully filtered,
// so use an explicit public all-ages artwork for the deterministic checks.
const { values } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://127.0.0.1:5173' },
    images: { type: 'string' },
    id: { type: 'string' },
    split: { type: 'boolean', default: false },
    site: { type: 'boolean', default: false },
    'require-live-app': { type: 'boolean', default: false },
    'probe-key': { type: 'string' },
  },
});
function origin(input: string) {
  const url = new URL(input);
  assert.ok(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash);
  assert.ok(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
  );
  return url.origin;
}
const api = origin(values.api);
const images = origin(values.images || values.api);
const id = values.id ?? '61919630';
assert.match(id, /^[1-9]\d{0,14}$/);
assert.ok(
  !values.site || !values.split,
  'Use --site for the integrated app or --split for independent services',
);
install(new WebAssembly.Module(Uint8Array.from(await readFile('core/safety/filter.wasm'))));
const probeKey = values['probe-key'] || process.env.PIXIVIZ_PROBE_KEY || process.env.PROBE_KEY || '';
async function get(endpoint: string, expected = 200) {
  const start = performance.now();
  const result = await fetch(endpoint, {
    credentials: 'omit',
    redirect: 'error',
    headers: probeKey ? { 'x-pixiviz-probe': probeKey } : undefined,
    signal: AbortSignal.timeout(25000),
  });
  console.log(
    new URL(endpoint).pathname.split('/').slice(0, 4).join('/'),
    result.status,
    Math.round(performance.now() - start) + 'ms',
    result.headers.get('x-pixiviz-source') || '',
    result.headers.get('x-pixiviz-cache') || '',
    result.headers.get('x-pixiviz-edge') || result.headers.get('cf-cache-status') || '',
  );
  if (result.status !== expected) {
    const path = new URL(endpoint).pathname.split('/').slice(0, 4).join('/');
    const type = result.headers.get('content-type')?.split(';')[0];
    const code = type === 'application/json' ? (await result.json().catch(() => null))?.error : null;
    const cause = typeof code === 'string' && /^[a-z_]{1,48}$/.test(code) ? code : 'unexpected_response';
    assert.fail(path + ' returned ' + result.status + ' (' + cause + ')');
  }
  assert.equal(result.headers.get('set-cookie'), null);
  return result;
}
async function checkPage(artwork?: string) {
  const path = artwork ? '/pic/' + artwork : '/';
  const response = await get(api + path);
  assert.match(response.headers.get('content-type') || '', /^text\/html\b/i);
  // A 200 HTML shell can contain a failed SvelteKit fetch. Check those
  // responses separately so hydration data cannot pass as rendered content.
  const html = (await response.text()).replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (_, attrs: string, json: string) => {
      if (attrs.includes('data-sveltekit-fetched')) {
        const { status, body } = JSON.parse(json);
        assert.ok(status >= 200 && status < 300, path + ' SSR fetch returned ' + status);
        if (attrs.includes('/v1/')) {
          const payload = JSON.parse(body);
          assert.ok(!payload?.error, path + ' SSR API returned an error');
          if (artwork && attrs.includes('/illust/detail')) {
            assert.equal(payload?.illust?.id, Number(artwork), path + ' SSR fetched the wrong artwork');
          }
        }
      }
      return '';
    },
  );
  assert.ok(/<article\b/i.test(html), path + ' SSR rendered no artwork');
  if (artwork) {
    const canonical = html.match(/<link\b[^>]*\srel=["']canonical["'][^>]*>/i)?.[0];
    assert.equal(
      canonical?.match(/\shref=["']([^"']+)["']/i)?.[1],
      api + path,
      'Wrong canonical artwork URL',
    );
  } else {
    assert.ok(
      /<a\b[^>]*\shref=["']\/pic\/[1-9]\d*["']/i.test(html),
      'Homepage SSR rendered no artwork links',
    );
  }
}
async function call<R extends Route>(route: R, params: Record<string, string> = {}) {
  const result = await get(api + '/v1/' + route + '?' + new URLSearchParams(params));
  const cache = result.headers.get('x-pixiviz-cache');
  if (values['require-live-app']) {
    assert.equal(result.headers.get('x-pixiviz-source'), 'app', route + ' did not use Pixiv App');
    assert.equal(cache, 'off', 'Use API_STORAGE=off on an isolated instance for live credential checks');
  }
  assert.notEqual(
    cache,
    'write-failed',
    route + ' failed to persist data. Check migrations and storage bindings.',
  );
  const raw = await result.json();
  const data = restorePublic({ route, id: params.id }, raw);
  assert.ok(data);
  if ('illusts' in data) assert.equal(data.illusts.length, raw.illusts.length);
  if (route.includes('search')) assert.match(result.headers.get('cache-control') || '', /no-store/);
  return { data: data as Responses[R], cache, cdnHit: result.headers.get('cf-cache-status') === 'HIT' };
}
assert.equal((await (await get(api + '/v1/ping')).json()).pong, 1);
assert.ok((await (await get(images + '/image/health')).json()).ok);
if (values.split) {
  await get(api + '/image/health', 404);
  await get(images + '/v1/ping', 404);
}
if (values.site) {
  // /jdc can fall back to a default directory during a D1 outage.
  // Check the independent public feed as well as the directory.
  const feed = await (await get(api + '/announcements')).json();
  assert.ok(Array.isArray(feed.announcements));
  const envelope = await (await get(api + '/jdc')).json();
  assert.equal(envelope.code, 0);
  const directory = parseDirectory(envelope.data, 'pixiviz', decodeSettings);
  console.log('Directory revision', directory.revision);
  const manifest = await (await get(api + '/manifest.webmanifest')).json();
  assert.equal(manifest.scope, '/');
  const worker = await get(api + '/service-worker.js');
  assert.match(worker.headers.get('content-type') || '', /javascript/);
  assert.ok((await worker.text()).trim());
  const admin = await get(api + '/admin', 403);
  assert.match(admin.headers.get('cache-control') || '', /no-store/);
  await admin.body?.cancel();
}
const denied = await get(api + '/v1/illust/search?word=R18', 403);
assert.equal((await denied.json()).error, 'filtered');
await get(images + '/image/invalid', 400);
// Check public list access before looking up an individual work. A provider
// refusal on detail triggers a withdrawal to protect other cached responses.
await call('illust/rank', { mode: 'day' });
if (values.site) await checkPage();
const first = await call('illust/detail', { id });
const { illust } = first.data;
assert.equal(illust.id, Number(id));
const again = await call('illust/detail', { id });
// A CDN hit replays the fill's origin headers, which may still say "miss".
if (!again.cdnHit) {
  assert.ok(
    again.cache === (first.cache === 'off' ? 'off' : 'hit') ||
      (first.cache === 'budget' && again.cache === 'budget'),
    'Unexpected cache state on repeated detail request',
  );
}
if (values.site && values.id) await checkPage(id);
const file = await get(images + '/image' + imagePath(illust.image_urls.large));
assert.match(file.headers.get('content-type') || '', /^image\/(jpeg|png|webp|avif|gif)/);
assert.ok((await file.arrayBuffer()).byteLength > 256);
const { user } = (await call('user/detail', { id: String(illust.user.id) })).data;
assert.equal(user.id, illust.user.id);
await call('user/illusts', { id: String(user.id) });
await call('illust/search', { word: '風景', target: 'tag' });
await call('search/suggestions', { keyword: '風景' });
await call('user/search', { keyword: String(user.id) });
await call('illust/related', { id, local: '1' });
await call('illust/related', { id, local: '1' });
console.log('Smoke checks passed.');
