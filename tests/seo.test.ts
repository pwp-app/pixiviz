import assert from 'node:assert/strict';
import test from 'node:test';
import { rankingList, rankingPages, shareText } from '../src/lib/seo';
import { art } from './fixtures';

test('public labels keep the site brand and omit third-party branding without renaming creators', () => {
  assert.equal(shareText('Pixiviz 插画日榜'), 'Pixiviz 插画日榜');
  for (const text of ['PIXIV 日榜', '作品来自ｐｉｘｉｖ', 'https://www.pixiv.net/users/123']) {
    assert.equal(shareText(text, '画师 123'), '画师 123');
  }
  assert.deepEqual(
    rankingPages.slice(0, 3).map((page) => page.title),
    ['插画日榜', '插画周榜', '插画月榜'],
  );
});

test('structured lists retain gaps after filtering and never claim ranks for local substitutes', () => {
  const origin = 'https://gallery.example.org';
  const gallery = {
    has_more: false,
    illusts: [art(5, { rank: 2 }), art(6, { rank: 3, title: 'Pixiv' }), art(7), art(8, { rank: 9 })],
  };
  const list = rankingList(gallery, origin);
  assert.deepEqual(
    list?.itemListElement.map(({ position }) => position),
    [2, 9],
  );
  assert.equal(rankingList({ ...gallery, local_only: true }, origin), undefined);
  assert.equal(rankingList(null, origin), undefined);
  assert.equal(rankingList({ has_more: false, illusts: [] }, origin), undefined);
});
