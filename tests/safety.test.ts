import { nodeResponse } from '../src/lib/server/node-response';
import { restorePublic } from '../core/pixiv/public';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BLOCK, LEGACY, REVIEW, classify } from '../core/safety/filter';
import { hasRating, risky, riskyTag, restricted } from '../core/safety/metadata';
import { artwork, gallery, profile, previews, animation } from '../core/pixiv/normalize';
import { api } from '../core/pixiv/api';
import { art, database, local, mock, pagePath } from './fixtures';

test('every encoded legacy entry survives compilation and remains active', () => {
  const original: string[] = JSON.parse(readFileSync('core/pixiv/words.json', 'utf8'));
  const words = original.map((v) => decodeURIComponent(atob(v)));
  const source = readFileSync('moderation/lexicon/legacy.txt', 'utf8')
    .trim()
    .split('\n')
    .filter((v) => !v.startsWith('#'));
  assert.deepEqual([...words].sort(), source.sort());
  for (const word of words) assert.ok(classify(word) & LEGACY);
  assert.strictEqual(classify('湖畔的树 風景 blue'), 0);
  assert.ok(classify('内衣') & REVIEW);
  for (const marker of ['Ｒ－１８', 'R.1_8G', 'r\u200b１８', 'R\u00ad18', '18禁', 'N.S.F.W', '水着']) {
    assert.ok(classify(marker) & BLOCK, marker);
  }
  assert.equal(classify('x'.repeat(65537)), BLOCK);
});

test('all public art requires explicit all-ages evidence and no conflicting flags', () => {
  const work = art(123);
  assert.ok(artwork(work));
  assert.equal(artwork({ ...work, x_restrict: undefined }), null);
  for (const flags of [
    { x_restrict: 1 },
    { xRestrict: '2' },
    { is_r18: true },
    { isR18: true },
    { r18g: 1 },
    { isR18G: true },
    { restrict: 1 },
    { isMasked: true },
    { is_login_only: '1' },
    { visibilityScope: 1 },
    { isPrivate: true },
    { sl: 3 },
    { sanity_level: 4 },
    { sanityLevel: 6 },
    { isVisible: false },
    { visible: false },
    { r18G: true },
    { R18: 1 },
    { is_sensitive: 1 },
    { sensitive: '1' },
    { nsfw: true },
    { isAdultContent: true },
    { isNsfw: true },
    { is_visible: false },
    { age_restriction: 18 },
    { ageLimit: 18 },
    { rating: 'r18' },
    { contentRating: 'adult' },
    { illustContentType: { sexual: 1 } },
    { illust_content_type: { violent: true } },
  ]) {
    assert.ok(restricted(flags));
    assert.equal(artwork({ ...work, ...flags }), null);
  }
  assert.ok(artwork({ ...work, x_restrict: undefined, illust_content_type: { sexual: 0 } }));
  assert.equal(
    artwork({ ...work, x_restrict: undefined, illust_content_type: { sexual: 0, lo: true } }),
    null,
  );
});

test('absent flag containers are neutral and translated tags still check every field', () => {
  for (const missing of [undefined, null, '', false, 0, [], {}]) {
    assert.equal(restricted(missing), false);
    assert.equal(hasRating(missing), false);
    assert.equal(riskyTag({ name: 'lake', translation: missing, translations: missing }), false);
  }
  for (const flag of [0, false, '0']) {
    assert.equal(hasRating({ illustContentType: { sexual: flag } }), true);
    assert.equal(restricted({ illustContentType: { sexual: flag } }), false);
  }
  for (const key of ['translation', 'translations']) {
    assert.ok(riskyTag({ name: 'lake', [key]: { en: 'lake', zh: { translation: 'R-18' } } }));
    assert.ok(riskyTag({ name: 'lake', [key]: { en: 'lake', fr: { isAdult: true } } }));
    assert.ok(riskyTag({ name: 'lake', [key]: { illust_content_type: { violent: true } } }));
  }
  for (const key of ['name', 'tag', 'tag_name', 'translated_name', 'translatedName']) {
    assert.ok(riskyTag({ [key]: { tag: 'R-18' } }));
  }
  // Tags may arrive as text or as an object with flags on the container.
  assert.ok(riskyTag('描き方'));
  assert.ok(risky({ tags: { isR18: true, tags: [] } }));
  assert.ok(restricted(Object.defineProperty({}, 'isR18', { value: true })));
});

test('evaluate the entire source before trimming, including tags, translations, captions and authors', () => {
  const work = art(103);
  for (const tag of [
    'R18',
    '尻',
    '描き方',
    { name: 'lake', translation: { fr: 'R-18G' } },
    { tag_name: 'R18' },
    { name: 'forest', translated_name: '水着' },
    { tag: 'bird', xRestrict: 1 },
    { tag: 'lake', translation: { isR18: true } },
    { name: 'trees', translations: { ja: { name: 'R18G' } } },
  ]) {
    assert.equal(riskyTag(tag), true);
    assert.ok(risky({ ...work, tags: { tags: [tag] } }));
    assert.equal(artwork({ ...work, tags: [...Array(45).fill({ name: 'sky' }), tag] }), null);
  }
  assert.equal(artwork({ ...work, caption: 'a'.repeat(6500) + ' R18' }), null);
  assert.equal(artwork({ ...work, caption: 'R<br>18' }), null);
  assert.equal(artwork({ ...work, alt: 'R-18G' }), null);
  assert.equal(artwork({ ...work, titleCaptionTranslation: { caption: 'R18' } }), null);
  assert.equal(artwork({ ...work, tags: { tags: [], isR18: 1 } }), null);
  assert.equal(artwork({ ...work, titleCaptionTranslation: { isR18: true } }), null);
  assert.equal(artwork({ ...work, meta_single_page: { is_r18g: true } }), null);
  assert.equal(artwork({ ...work, caption: 'R&#x31;8' }), null);
  assert.equal(artwork({ ...work, tags: [{ name: 'R<br>18' }] }), null);
  assert.ok(risky({ ...work, tags: [{ name: 'R&#49;8' }] }));
  assert.ok(risky({ ...work, tags: { tags: [{ name: 'R&#x000031;8' }] } }));
  assert.ok(risky({ ...work, title_caption_translation: { caption: 'R18' }, titleCaptionTranslation: {} }));
  assert.throws(() => artwork(work, [...Array(205).fill({}), { isR18: true }]), /filtered/);
  assert.equal(
    gallery([work, ...Array(101).fill(work), { ...work, x_restrict: 1 }], false).illusts.length,
    0,
  );
  assert.ok(
    previews([
      { user: work.user, illusts: [work] },
      { user: work.user, illusts: [{ ...work, r18: 1 }] },
    ]).every((p) => !p.illusts.length),
  );
  assert.equal(artwork({ ...work, user: { ...work.user, name: 'R18' } }), null);
  assert.throws(() => artwork(work, [{ xRestrict: 2 }]), /filtered/);
  assert.throws(() => profile({ user: { ...work.user, comment: 'R18' } }), /filtered/);
  assert.throws(() => profile({ user: work.user, profile: { region: 'R18' } }), /filtered/);
  assert.deepEqual(previews([{ user: work.user, illusts: [{ ...work, x_restrict: 1 }] }])[0].illusts, []);
  assert.equal(previews([{ user: work.user, illusts: [], isR18: true }]).length, 0);
  const items = gallery([{ ...work, x_restrict: 1 }, art(105), art(105)], true, 50).illusts;
  assert.equal(items.length, 1);
  assert.equal(items[0].rank, 52);
  const ugoira = {
    src: 'https://i.pximg.net/img-zip-ugoira' + pagePath(1) + '_ugoira600x600.zip',
    frames: [{ file: '01.jpg', delay: 100 }],
  };
  assert.equal(animation(ugoira).ugoira_metadata.frames.length, 1);
  assert.throws(() => animation({ ...ugoira, frames: [{ file: '../bad.jpg' }] }), /invalid_upstream/);
  assert.throws(() => animation({ ...ugoira, is_r18g: true }), /filtered/);
});

test('reject metadata from both API families, including the parent envelope and animation subject', async () => {
  for (const mode of ['web', 'app']) {
    for (const route of ['illust/detail', 'ugoira/meta']) {
      let requests = 0;
      const item = { ...art(901), type: 'ugoira', x_restrict: 1 };
      const response = await api(local('/v1/' + route + '?id=901'), {
        PIXIV_MODE: mode,
        PIXIV_ACCESS_TOKEN: 'fixture',
        request: mock(() => {
          requests++;
          return Response.json(mode === 'web' ? { body: item } : { illust: item });
        }),
      });
      assert.equal(response.status, 403);
      assert.equal(requests, 1);
      assert.doesNotMatch(await response.text(), /湖上|pximg|fixture/);
    }
    const top = await api(local('/v1/illust/rank'), {
      PIXIV_MODE: mode,
      PIXIV_ACCESS_TOKEN: 'fixture',
      request: mock(() => Response.json({ isR18: true, illusts: [art(900)], contents: [art(900)] })),
    });
    assert.equal(top.status, 403);
  }
  const suggestions = await api(local('/v1/search/suggestions?keyword=lake'), {
    request: mock(() =>
      Response.json({
        candidates: [
          { tag_name: 'lake' },
          { tag_name: 'R-18' },
          { tag_name: 'water', isAdult: true },
          { tag_name: '\u200b' },
          { tag_name: 'x'.repeat(101) },
          { tag_name: 'lake\u202e' },
        ],
      }),
    ),
  });
  assert.deepEqual(await suggestions.json(), ['lake']);
  assert.equal(suggestions.headers.get('cache-control'), 'private, no-store');
  const appSuggestions = await api(local('/v1/search/suggestions?keyword=lake'), {
    PIXIV_MODE: 'app',
    PIXIV_TOKEN_POOL: JSON.stringify([{ id: 'first', accessToken: 'authorized-test' }]),
    request: mock((url, options) => {
      assert.equal(url.origin + url.pathname, 'https://app-api.pixiv.net/v2/search/autocomplete');
      assert.equal(url.searchParams.get('word'), 'lake');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer authorized-test');
      return Response.json({
        tags: [
          { name: '湖', translated_name: 'lake' },
          { name: '湖', translated_name: 'lake' },
          { name: 'hidden', translated_name: 'R-18' },
          { name: 'Ｒ\u115f１８' },
          { name: 'x'.repeat(101) },
          { name: 'restricted', x_restrict: 1 },
        ],
      });
    }),
  });
  assert.equal(appSuggestions.headers.get('x-pixiviz-source'), 'app');
  assert.deepEqual(await appSuggestions.json(), ['湖']);
});

test('stored and failover responses retain provenance but cannot override policy or substitute media', () => {
  const item = art(1947);
  const galleryBody = {
    illusts: [item, art(1948), { ...item, r18: true }],
    has_more: true,
    local_only: true,
  };
  const restored = restorePublic({ route: 'illust/related', id: 11 }, galleryBody);
  assert.ok(restored && 'illusts' in restored);
  assert.deepEqual(
    restored.illusts.map((work) => work.id),
    [1948],
  );
  assert.ok(restored.local_only);
  assert.throws(() => restorePublic({ route: 'illust/rank' }, { ...galleryBody, isR18: true }), /filtered/);
  assert.throws(
    () =>
      restorePublic(
        { route: 'illust/detail', id: 1947 },
        { illust: { ...item, image_urls: art(99).image_urls } },
      ),
    /filtered/,
  );
  assert.equal(restorePublic({ route: 'illust/detail', id: 1948 }, { illust: item }), undefined);
  assert.deepEqual(
    restorePublic({ route: 'search/suggestions' }, [
      '树',
      ' 树 ',
      'R.1.8',
      'Ｒ\u115f１８',
      '\u200b',
      {},
      'a'.repeat(101),
    ]),
    ['树'],
  );
  const animation = {
    src: 'https://i.pximg.net/img-zip-ugoira' + pagePath(1) + '_ugoira600x600.zip',
    frames: [{ file: '01.jpg', delay: 100 }],
  };
  assert.throws(() => restorePublic({ route: 'ugoira/meta', id: 2 }, animation), /invalid_upstream/);
});

test('external nodes cannot serialize filtered or unrecognized payloads into the SSR hydration data', async () => {
  const url = new URL('https://node.example/v1/illust/rank?mode=day');
  const payload = {
    internal: 'server-only',
    illusts: [
      { ...art(120), trace: 'server-only' },
      { ...art(121), x_restrict: 1, title: 'removed' },
    ],
    has_more: true,
  };
  const response = await nodeResponse(
    url,
    Response.json(payload, {
      headers: {
        'access-control-allow-origin': '*',
        'set-cookie': 'private',
      },
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const body = await response.text();
  assert.doesNotMatch(body, /removed|server-only/);
  assert.equal(JSON.parse(body).illusts.length, 1);
  const search = new URL('/v1/illust/search?word=lake', url);
  const failed = await nodeResponse(search, Response.json({ ...payload, error: 'moderation_unavailable' }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'moderation_unavailable' });
  for (const [key, value] of [
    ['x-pixiviz-review', 'local-only'],
    ['x-pixiviz-cache', 'stale'],
  ]) {
    const mandatory = new URL('/v1/illust/search?word=内衣', url);
    const weak = await nodeResponse(mandatory, Response.json(payload, { headers: { [key]: value } }));
    assert.equal(weak.status, 503);
    assert.deepEqual(await weak.json(), { error: 'moderation_unavailable' });
  }
  for (const unsafe of [
    Response.json({ error: 'filtered', debug: 'server-only' }, { status: 403 }),
    Response.json({ ...payload, sensitive: true }),
    Response.json({ ...payload, isR18: true }),
    Response.redirect('https://unapproved.example/'),
    new Response('server-only', { status: 403 }),
  ]) {
    const denial = await nodeResponse(url, unsafe);
    assert.equal(denial.status, 403);
    assert.doesNotMatch(await denial.text(), /server-only|removed|unapproved/);
  }
});

test('public web rankings batch-verify summaries to filter out sl>=3, unlisted and caption-blocked works', async (t) => {
  const { DB, sqlite } = database(t);
  const rawRankingItem = (id: number, rank: number) => ({
    illust_id: id,
    rank,
    title: '作品 ' + id,
    tags: ['風景'],
    illust_type: '0',
    illust_page_count: '1',
    user_id: id + 1000,
    user_name: '作者 ' + id,
    width: 1200,
    height: 900,
    url: 'https://i.pximg.net/c/240x480/img-master' + pagePath(id) + '_p0_master1200.jpg',
    illust_content_type: { sexual: 0, lo: false, grotesque: false, violent: false },
  });
  const response = await api(local('/v1/illust/rank?mode=day'), {
    DB,
    PIXIV_MODE: 'web',
    request: mock((url) => {
      if (url.pathname === '/ranking.php') {
        return Response.json({
          date: '20261229',
          next: false,
          contents: [
            rawRankingItem(9501, 1),
            rawRankingItem(9502, 2),
            rawRankingItem(9503, 3),
            rawRankingItem(9504, 4),
          ],
        });
      }
      assert.equal(url.pathname, '/ajax/illust/recommend/illusts');
      return Response.json({
        body: {
          illusts: [
            { id: 9501, sl: 2, xRestrict: 0, restrict: 0, description: '晴朗天空' },
            { id: 9502, sl: 4, xRestrict: 0, restrict: 0, description: '高于公开阈值' },
            { id: 9503, sl: 2, xRestrict: 0, restrict: 0, description: '包含 R18 字样' },
            // 9504 omitted by upstream (unlisted / deleted / private)
          ],
        },
      });
    }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { illusts: { id: number; rank: number }[] };
  assert.deepEqual(
    body.illusts.map((item) => [item.id, item.rank]),
    [[9501, 1]],
  );
  const withdrawn = sqlite
    .prepare('SELECT id FROM art_withdrawals ORDER BY id')
    .all()
    .map((row) => row.id);
  assert.deepEqual(withdrawn, [9502, 9503]);
});
