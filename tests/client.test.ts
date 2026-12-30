import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { AES } from 'crypto-es';
import { parseDirectory, alternateSite } from '#jindan';
import { importPixland, oldJSON } from '../src/lib/client/legacy';
import { applyChange, emptyLibrary, folderName, parseLibrary, snapshot, collected } from '../src/lib/library';
import { parseBackup, planImport } from '../src/lib/library-import';
import { NavigationCache } from '../src/lib/client/back';
import { download, filename } from '../src/lib/client/media';
import { target, dateString } from '../src/lib/links';
import { planTransition } from '../src/lib/client/transitions';
import {
  canCacheResponse,
  enableApiCache,
  probeImageDenial,
  readApiCache,
  readSwrApiCache,
  resetApiCache,
  suppressWork,
  writeApiCache,
} from '../src/lib/client/api-cache';
import {
  canStoreImageBytes,
  hasValidImageSignature,
  isCacheableImagePath,
} from '../src/lib/image-cache-guard';
import { decodeSettings, publicDirectory } from '../src/lib/directory';
import { originsForMigration } from '../src/lib/server/migration';
import { costs, example } from '../scripts/storage-cost';
import { art } from './fixtures';

// A synthetic response produced with the original CryptoJS 4.2.0 client.
// Keep this independent of the library used to read it.
test('the Pixland reader accepts pre-upgrade ciphertext with non-ASCII folder names', async (t) => {
  const oldCipher =
    'U2FsdGVkX1/jgRb32Aw6jW8guw6XpI2IfZH1DXTMoqBAImP5vy22OPHBsxMdbZIbG3LU28XuQGop3R73wyYrv2FsRIZ54lNwJegIqDbaA4TbfBEvzG6Ls258LJ9Ml5+/';
  t.mock.method(globalThis, 'fetch', async () => new Response(oldCipher));
  const value = await importPixland('reader', 'fixture', new AbortController().signal);
  assert.deepEqual(value.folders['旅行'], []);
  assert.equal(value.cleared, 1650000005000);
});

test('legacy Level.js bytes and Pixland v0.1.3 ciphertext can only restore safe items', async (t) => {
  const input = {
    history: [
      { i: 100, o: 1650000020 },
      { i: 100, o: 1650000010 },
      { i: 101, o: 1650000001 },
      { i: 102, o: 1650000066 },
    ],
    collection: { default: [{ i: 100, t: 1650000020 }], 旅行: [{ i: 100, t: 1650000021 }] },
    picData: { 100: art(100), 101: art(101), 102: { ...art(102), xRestrict: 2 } },
    lastHistoryClear: 1650000005,
  };
  const asText = JSON.stringify(JSON.stringify(input));
  assert.deepEqual(oldJSON(new TextEncoder().encode(asText)), input);
  let password = 'fixture';
  for (let i = 0; i < 16; i++) password = createHash('sha256').update(password).digest('hex');
  const encoded = AES.encrypt(asText, password).toString();
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /^https:\/\/worker\.pixland\.pwp\.app\/userData\/[a-f0-9]{40}$/);
    return new Response(encoded);
  });
  const signal = new AbortController().signal;
  const imported = await importPixland('reader', 'fixture', signal);
  assert.deepEqual(imported, parseLibrary(input));
  assert.deepEqual(
    imported.history.map((item) => [item.id, item.at]),
    [[100, 1650000020000]],
  );
  assert.deepEqual(Object.keys(imported.folders), ['default', '旅行']);
  assert.equal(collected(imported).length, 1);
  await assert.rejects(importPixland('reader', 'incorrect', signal), /import_failed/);
  const modern = JSON.stringify(imported);
  assert.deepEqual(parseBackup(modern), imported);
  for (const text of [
    asText,
    JSON.stringify(input),
    encoded,
    JSON.stringify(modern),
    '{"folders":{}}',
    JSON.stringify({ ...imported, version: 1 }),
    JSON.stringify({ ...imported, history: [{ i: 100 }] }),
    JSON.stringify({ ...imported, collection: {} }),
    JSON.stringify({ ...imported, folders: { bad: 1 } }),
  ])
    assert.throws(() => parseBackup(text), /invalid_backup/);
  assert.throws(() => parseLibrary({ version: 5, history: [] }), /invalid_backup/);
  assert.throws(() => folderName('__proto__'), /invalid_folder/);
});

test('replaying favorites and clears is idempotent and separates folder scope', () => {
  const item = snapshot(art(500), 1750000000000);
  const change = { kind: 'save' as const, folder: '星空', item };
  let library = applyChange(emptyLibrary(), change);
  library = applyChange(library, change);
  library = applyChange(library, { kind: 'view', item });
  const cleaned = applyChange(library, { kind: 'clear', before: item.at });
  assert.equal(cleaned.history.length, 0);
  assert.deepEqual(applyChange(cleaned, { kind: 'merge', data: library }), cleaned);
  assert.equal(library.folders.星空.length, 1);
  const other = applyChange(cleaned, { ...change, folder: '副本' });
  const removed = applyChange(other, { kind: 'remove', id: item.id, folder: '副本' });
  assert.deepEqual(removed.folders.副本, []);
  assert.ok(removed.folders.星空.length);
  assert.equal(collected(applyChange(removed, { kind: 'remove', id: item.id })).length, 0);
  assert.throws(() => snapshot({ ...art(1), r18: true }));
  assert.equal(snapshot({ ...art(1), image_urls: art(2).image_urls }).image_urls.medium, '');
});

test('undated records stay stable and legacy indices cannot hide restricted or mismatched pictures', () => {
  const data = {
    history: [
      { i: 1, x_restrict: 1 },
      { i: 2, tags: ['R18'] },
      { i: 3 },
      { i: 4 },
      { id: 5 },
      { id: 6, _ctime: 1700000000 },
    ],
    picData: { 1: art(1), 2: art(2), 3: art(99) },
  };
  const first = parseLibrary(data);
  assert.deepEqual(
    first.history.map((item) => [item.id, item.at]),
    [
      [6, 1700000000000],
      [5, 0],
    ],
  );
  assert.deepEqual(parseLibrary(first), first);
  assert.equal(planImport(first, parseLibrary(data), false, true).changed, false);
  assert.deepEqual(parseLibrary({ ...data, lastHistoryClear: 1710000000 }).history, []);
  const cleared = applyChange(first, { kind: 'clear', before: 1710000000000 });
  assert.equal(planImport(cleared, first, false, true).changed, false);
});

test('migration only queues opted-in differences and scopes clear markers to their own library', () => {
  const at = 1720000000000;
  const entry = (id: number, delta: number) => snapshot(art(id), at + delta);
  const account = emptyLibrary();
  account.cleared = at;
  account.history = [entry(6, 60), entry(5, 50)];
  account.folders.default = [entry(5, 50)];
  const source = emptyLibrary();
  source.cleared = at + 90;
  source.history = [entry(8, 180), entry(5, 150), entry(1, 10)];
  source.folders = { default: [entry(7, 70), entry(5, 90)], 书架: [entry(5, 90)] };
  const favorites = planImport(account, source, true, false);
  assert.equal(favorites.newFavorites, 1);
  assert.equal(favorites.copies, 2);
  assert.deepEqual(favorites.additions.history, []);
  assert.deepEqual(favorites.additions.folders.default, [entry(7, 70)]);
  const next = applyChange(account, { kind: 'merge', data: favorites.additions });
  assert.deepEqual(next.history, account.history);
  assert.equal(next.folders.default[1].at, at + 50);
  assert.equal(planImport(next, source, true, false).changed, false);
  const history = planImport(next, source, false, true);
  assert.equal(history.newHistory, 1);
  assert.equal(history.updated, 1);
  assert.deepEqual(history.additions.folders, { default: [] });
  const merged = applyChange(next, { kind: 'merge', data: history.additions });
  assert.deepEqual(merged, applyChange(account, { kind: 'merge', data: source }));
  assert.equal(merged.cleared, at);
  assert.deepEqual(
    merged.history.map((item) => item.id),
    [8, 5, 6],
  );
  assert.equal(planImport(merged, source, true, true).changed, false);
  const later = applyChange(account, { kind: 'clear', before: at + 200 });
  assert.equal(planImport(later, source, false, true).changed, false);
  assert.equal(planImport(later, source, false, true).beforeClear, 2);
});

test('migration warns about displaced history and retains every favorite across full folders', () => {
  const at = 1720000000000;
  const entry = (id: number) => snapshot(art(id), at + id);
  const target = emptyLibrary();
  target.history = Array.from({ length: 200 }, (_, i) => entry(300 - i));
  target.folders.default = Array.from({ length: 500 }, (_, i) => entry(500 - i));
  const source = emptyLibrary();
  source.history = [entry(301), entry(100)];
  source.folders.default = Array.from({ length: 502 }, (_, i) => entry(1001 - i));
  const plan = planImport(target, source, true, true);
  assert.equal(plan.replaced, 1);
  assert.equal(plan.newHistory, 1);
  assert.equal(plan.historyTotal, 200);
  assert.equal(plan.favoritesTotal, 1001);
  assert.equal(plan.continuations, 2);
  const next = applyChange(target, { kind: 'merge', data: plan.additions });
  assert.deepEqual(next, applyChange(target, { kind: 'merge', data: source }));
  assert.equal(next.history.at(-1)?.id, 102);
  assert.deepEqual(next.folders.default, target.folders.default);
  assert.equal(next.folders['默认收藏夹（导入 2）'].length, 500);
  assert.equal(next.folders['默认收藏夹（导入 3）'].length, 1);
  assert.equal(planImport(next, source, true, true).changed, false);
  assert.deepEqual(applyChange(next, { kind: 'merge', data: plan.additions }), next);
});

test('back navigation only persists small ephemeral handles', () => {
  const pages = new NavigationCache<{ search: string }>(3);
  const a = pages.save({ search: 'lake' }, 1);
  const b = pages.save({ search: 'tree' }, 3);
  assert.equal(pages.take(a), undefined);
  assert.ok(b && !b.includes('tree'));
  assert.equal(pages.take(b)?.search, 'tree');
  assert.equal(pages.take(b), undefined);
  assert.equal(pages.save({ search: 'long' }, 4), undefined);
});

test('links, Japan ranking date, safe filenames and failover limits', async (t) => {
  assert.equal(target('https://www.pixiv.net/en/artworks/222?t=1'), '/pic/222');
  assert.equal(target('https://pixiv.net/users/50'), '/artist/50');
  assert.equal(target('102', true), '/artist/102');
  assert.equal(target('天/空'), '/search/' + encodeURIComponent('天/空'));
  for (const word of ['\u200b', 'a\u202eb', 'x'.repeat(101), 'x'.repeat(99) + '🌊', 'x\ud800'])
    assert.equal(target(word), '');
  assert.equal(dateString('2025-12-31T18:00:00Z'), '2026 年 1 月 1 日');
  const item = art(5, { title: '../test/name' });
  const name = filename(item, { singleFileName: '{title}_{id}', multiFileName: '{id}_{index}' });
  assert.equal(name, '_test_name_5.jpg');
  const attempts = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  await assert.rejects(
    download(item.image_urls.large, ['https://a.test', 'https://b.test'], new AbortController().signal),
    /download_failed/,
  );
  assert.equal(attempts.mock.callCount(), 1);
});

test('directory projection, expiration and same-site, cross-origin PWA associations', () => {
  const main = 'https://new.example.org';
  const old = 'https://www.example.org';
  const raw = {
    sites: [main, old],
    ignored: 'private',
    services: { api: ['https://api.example.org'], assets: ['https://static.example.org'] },
    settings: {
      registration: false,
      guide: 'javascript:void(0)',
      migrateFrom: [old, 'https://unrelated.example'],
      unknown: 'private',
    },
  };
  const dir = publicDirectory(raw, 12);
  assert.ok(!JSON.stringify(dir).includes('private'));
  assert.equal(dir.settings.registration, false);
  assert.deepEqual(dir.services.assets, ['https://static.example.org']);
  assert.throws(() => publicDirectory({ services: { assets: ['https://bad.example.org/app.js'] } }, 12));
  assert.equal(dir.settings.guide, '');
  assert.deepEqual(JSON.parse(JSON.stringify(parseDirectory(dir, 'pixiviz', decodeSettings))), dir);
  assert.throws(() => parseDirectory({ ...dir, expiresAt: Date.now() - 1 }, 'pixiviz', decodeSettings));
  assert.deepEqual(originsForMigration(dir, main).previous, [old]);
  assert.ok(originsForMigration(dir, old).to);
  assert.ok(originsForMigration(dir, main).from);
  assert.ok(!originsForMigration(dir, 'https://unrelated.example').to);
  assert.equal(alternateSite(dir, new URL(old + '/pic/1?token=temp#position')), main + '/pic/1');
  assert.equal(alternateSite(dir, new URL(main + '/pic/1')), undefined);
  assert.throws(() => publicDirectory({ sites: ['http://no.test'] }, 1));
  assert.throws(() => publicDirectory({ services: { api: ['https://api.example.org/path'] } }, 1));
});

test('cost comparison accounts for included usage, R2 rounding and D1 capacity', () => {
  assert.equal(costs(example).D1_USD, 0);
  assert.equal(costs(example).R2_plus_shared_D1_USD, 16.2);
  assert.equal(costs({ ...example, gets: 10_000_001, puts: 1_000_001 }).R2_plus_shared_D1_USD, 4.86);
  const low = { ...example, gets: 4, puts: 2 };
  assert.equal(costs(low).choice, 'd1');
  assert.equal(costs({ ...low, 'd1-gb': 6 }).choice, 'r2');
  assert.equal(costs({ ...low, 'd1-gb': 10 }).choice, 'split-or-r2');
  assert.throws(() => costs({ ...low, gets: -1 }));
});

test('page transition planner distinguishes tabs, hierarchy depth, filters, shallow state and shared artworks', () => {
  const go = (from: string, to: string, extra: Partial<Parameters<typeof planTransition>[0]> = {}) =>
    planTransition({
      from: new URL('https://pixiviz.test' + from),
      to: new URL('https://pixiviz.test' + to),
      type: 'link',
      shallow: false,
      willUnload: false,
      ...extra,
    });

  assert.equal(go('/pic/71', '/pic/71', { shallow: true }), null);
  assert.equal(go('/rank', '/rank'), null);
  assert.equal(go('/', '/rank', { willUnload: true }), null);

  assert.deepEqual(go('/', '/rank')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/rank', '/history')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/history', '/collection')?.types, ['backward', 'chrome']);
  assert.deepEqual(go('/rank', '/')?.types, ['backward', 'chrome']);

  assert.deepEqual(go('/search/%E6%B9%96', '/usearch/%E6%B9%96')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/usearch/%E6%B9%96', '/search/%E6%B9%96')?.types, ['backward', 'chrome']);
  assert.deepEqual(go('/privacy', '/tos')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/tos', '/privacy')?.types, ['backward', 'chrome']);

  assert.deepEqual(go('/', '/?mode=week')?.types, ['filter', 'chrome']);
  assert.deepEqual(go('/rank?mode=day', '/rank?mode=week&date=2026-10-15')?.types, ['filter', 'chrome']);

  assert.deepEqual(go('/', '/search/%E6%B9%96')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/usearch/%E6%B5%B7', '/artist/93')?.types, ['forward', 'chrome']);
  assert.deepEqual(go('/artist/93', '/rank')?.types, ['backward', 'chrome']);

  assert.deepEqual(go('/', '/pic/145'), {
    types: ['detail-in'],
    targetArtId: '145',
    sourceArtId: null,
  });
  assert.deepEqual(go('/pic/145', '/', { type: 'popstate', delta: -1 }), {
    types: ['detail-out'],
    targetArtId: null,
    sourceArtId: '145',
  });
  assert.deepEqual(go('/pic/101', '/pic/305'), {
    types: ['detail-in'],
    targetArtId: '305',
    sourceArtId: null,
  });
  assert.deepEqual(go('/pic/305', '/pic/101', { type: 'popstate', delta: -1 }), {
    types: ['detail-out'],
    targetArtId: null,
    sourceArtId: '305',
  });
  assert.deepEqual(go('/pic/145', '/artist/93')?.types, ['forward']);
  assert.deepEqual(go('/pic/145', '/')?.types, ['backward']);
  assert.deepEqual(go('/', '/pic/145', { maintenance: true })?.types, ['detail-in', 'chrome']);
});

test('client API and image caches serve validated entries, strip suppressed works and reject bad payloads', async () => {
  await resetApiCache(true);
  enableApiCache();
  const base = Date.now();
  const rankPayload = { illusts: [art(6101), art(6102)], has_more: true };

  // Reject stale, local-only, empty and mismatched payloads.
  assert.equal(
    canCacheResponse(
      'illust/rank',
      { mode: 'day' },
      rankPayload,
      new Headers({ 'x-pixiviz-cache': 'stale' }),
    ),
    false,
  );
  assert.equal(
    canCacheResponse(
      'illust/rank',
      { mode: 'day' },
      rankPayload,
      new Headers({ 'x-pixiviz-review': 'local-only' }),
    ),
    false,
  );
  assert.equal(
    canCacheResponse(
      'illust/rank',
      { mode: 'day' },
      rankPayload,
      new Headers({ 'cache-control': 'no-cache' }),
    ),
    false,
  );
  assert.equal(
    canCacheResponse(
      'illust/rank',
      { mode: 'day' },
      rankPayload,
      new Headers({ 'cache-control': 'no-store' }),
    ),
    false,
  );
  assert.equal(
    canCacheResponse(
      'illust/search',
      { word: '湖' },
      rankPayload,
      new Headers({ 'cache-control': 'private, no-store' }),
    ),
    false,
  );
  const term = { keyword: '湖' };
  await writeApiCache('illust/search', { word: '湖' }, rankPayload);
  await writeApiCache('user/search', term, {
    user_previews: [{ user: art(6101).user, illusts: [art(6101)] }],
    has_more: false,
  });
  await writeApiCache('search/suggestions', term, ['湖']);
  for (const route of ['illust/search', 'user/search', 'search/suggestions'] as const) {
    const params = route === 'illust/search' ? { word: '湖' } : term;
    assert.equal(await readSwrApiCache(route, params), undefined);
    assert.equal(await readApiCache(route, params, true), undefined);
  }
  assert.equal(canCacheResponse('illust/rank', { mode: 'day' }, { illusts: [], has_more: false }), false);
  assert.equal(canCacheResponse('illust/detail', { id: 999 }, { illust: art(6101) }), false);

  await writeApiCache('illust/rank', { mode: 'day' }, rankPayload, new Headers(), base);
  await writeApiCache('illust/detail', { id: 6102 }, { illust: art(6102) }, new Headers(), base);

  const hit = await readApiCache('illust/rank', { mode: 'day' }, false, base + 60_000);
  assert.deepEqual(
    hit?.illusts.map((w) => w.id),
    [6101, 6102],
  );
  const freshSwr = await readSwrApiCache('illust/rank', { mode: 'day' }, base + 10 * 60_000);
  assert.equal(freshSwr?.stale, false);
  // Expired for fresh read after 25m, served immediately as stale-while-revalidate (<6h) and offline fallback (<24h).
  assert.equal(await readApiCache('illust/rank', { mode: 'day' }, false, base + 25 * 60_000), undefined);
  const staleSwr = await readSwrApiCache('illust/rank', { mode: 'day' }, base + 25 * 60_000);
  assert.equal(staleSwr?.stale, true);
  assert.equal(staleSwr?.value.illusts.length, 2);
  assert.equal(await readSwrApiCache('illust/rank', { mode: 'day' }, base + 7 * 3600_000), undefined);
  assert.equal(
    (await readApiCache('illust/rank', { mode: 'day' }, true, base + 25 * 60_000))?.illusts.length,
    2,
  );

  // Gateway challenge (`unavailable`) must NOT suppress an artwork; explicit `filtered` MUST suppress & evict it.
  assert.equal(
    await probeImageDenial('/image/test', 6101, async () =>
      Response.json({ error: 'unavailable' }, { status: 403 }),
    ),
    false,
  );
  assert.equal(
    await probeImageDenial('/image/test', 6102, async () =>
      Response.json({ error: 'filtered', sensitive: true }, { status: 403 }),
    ),
    true,
  );
  assert.equal(await readApiCache('illust/detail', { id: 6102 }, false, base + 1000), undefined);
  const filteredRank = await readApiCache('illust/rank', { mode: 'day' }, false, base + 1000);
  assert.deepEqual(
    filteredRank?.illusts.map((w) => w.id),
    [6101],
  );
  suppressWork(6101, base);
  assert.equal(await readApiCache('illust/rank', { mode: 'day' }, false, base + 1000), undefined);
  await resetApiCache(true);

  // Image path & binary signature validation prevents caching errors or truncated streams.
  assert.equal(isCacheableImagePath('/image/img-master/img/2026/07/01/10/30/02/101_p0_master1200.jpg'), true);
  assert.equal(isCacheableImagePath('/image/health'), false);
  assert.equal(
    isCacheableImagePath('/image/img-zip-ugoira/img/2026/07/01/10/30/02/101_ugoira600x600.zip'),
    false,
  );

  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const fakeHtml = new TextEncoder().encode('<!doctype html><html>error</html>');
  assert.equal(hasValidImageSignature(validPng, 'image/png'), true);
  assert.equal(hasValidImageSignature(fakeHtml, 'image/png'), false);
  assert.equal(
    canStoreImageBytes(
      new Response(validPng, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(validPng.byteLength) },
      }),
      validPng,
      1024,
    ),
    true,
  );
  // Mismatched content-length (truncated body), HTML disguised as image/png, no-store, or 403 must be rejected.
  assert.equal(
    canStoreImageBytes(
      new Response(validPng, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '999' },
      }),
      validPng,
      2048,
    ),
    false,
  );
  assert.equal(
    canStoreImageBytes(
      new Response(fakeHtml, { status: 200, headers: { 'content-type': 'image/png' } }),
      fakeHtml,
      2048,
    ),
    false,
  );
  assert.equal(
    canStoreImageBytes(
      new Response(validPng, {
        status: 200,
        headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store' },
      }),
      validPng,
      2048,
    ),
    false,
  );
});
