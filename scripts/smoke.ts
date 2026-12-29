import { strict as assert } from 'node:assert';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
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
    id: { type: 'string', default: '61919630' },
    split: { type: 'boolean', default: false },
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
const id = values.id;
assert.match(id, /^[1-9]\d{0,14}$/);
install(new WebAssembly.Module(Uint8Array.from(await readFile('core/safety/filter.wasm'))));
async function get(endpoint: string, expected = 200) {
  const start = performance.now();
  const result = await fetch(endpoint, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  });
  console.log(
    new URL(endpoint).pathname.split('/').slice(0, 4).join('/'),
    result.status,
    Math.round(performance.now() - start) + 'ms',
    result.headers.get('x-pixiviz-source') || '',
    result.headers.get('x-pixiviz-cache') || '',
  );
  assert.equal(result.status, expected);
  assert.equal(result.headers.get('set-cookie'), null);
  return result;
}
async function call<R extends Route>(route: R, params: Record<string, string> = {}) {
  const result = await get(api + '/v1/' + route + '?' + new URLSearchParams(params));
  const raw = await result.json();
  const data = restorePublic({ route, id: params.id }, raw);
  assert.ok(data);
  if ('illusts' in data) assert.equal(data.illusts.length, raw.illusts.length);
  if (route.includes('search')) assert.match(result.headers.get('cache-control') || '', /no-store/);
  return data as Responses[R];
}
assert.equal((await (await get(api + '/v1/ping')).json()).pong, 1);
assert.ok((await (await get(images + '/image/health')).json()).ok);
if (values.split) {
  await get(api + '/image/health', 404);
  await get(images + '/v1/ping', 404);
}
const denied = await get(api + '/v1/illust/search?word=R18', 403);
assert.equal((await denied.json()).error, 'filtered');
await get(images + '/image/invalid', 400);
const { illust } = await call('illust/detail', { id });
assert.equal(illust.id, Number(id));
await call('illust/detail', { id });
const file = await get(images + '/image' + imagePath(illust.image_urls.large));
assert.match(file.headers.get('content-type') || '', /^image\/(jpeg|png|webp|avif|gif)/);
assert.ok((await file.arrayBuffer()).byteLength > 256);
const { user } = await call('user/detail', { id: String(illust.user.id) });
assert.equal(user.id, illust.user.id);
await call('user/illusts', { id: String(user.id) });
await call('illust/rank', { mode: 'day' });
await call('illust/search', { word: '風景', target: 'tag' });
await call('search/suggestions', { keyword: '風景' });
await call('user/search', { keyword: String(user.id) });
await call('illust/related', { id, local: '1' });
await call('illust/related', { id, local: '1' });
console.log('Smoke checks passed.');
