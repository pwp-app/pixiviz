import type { Payload } from '../core/contracts';
import { activePolicy, cacheKey } from '../core/pixiv/api';
import { parseQuery } from '../core/pixiv/query';
import { snapshots } from '../core/pixiv/storage';
import { art, database } from './fixtures';

// Use the real compressed snapshot writer. The isolated test D1 can now render
// the first request in workerd without reaching either Pixiv or a fake route.
export async function initialState() {
  const { DB, sqlite } = database();
  try {
    const archive = snapshots(DB);
    const { policy } = activePolicy({ PIXIV_MODE: 'web', DECISION_MODE: 'off' });
    const put = async (path: string, data: Payload) => {
      const q = parseQuery(new URL('/v1/' + path, 'https://test.example'));
      await archive.put(cacheKey(q, policy), JSON.stringify({ data, created: Date.now(), source: 'web' }));
    };
    await put('illust/rank?mode=day', {
      has_more: false,
      illusts: Array.from({ length: 24 }, (_, i) =>
        art(41000 + i, { height: i ? 930 + (i % 6) * 280 : 600, rank: i + 1 }),
      ),
    });
    await put('illust/related?id=41000', {
      has_more: false,
      illusts: [art(42000, { height: 600 }), art(42001, { height: 700 })],
    });
    await put('illust/detail?id=41000', {
      illust: art(41000, { height: 600, caption: '风吹过水面，远山的倒影泛起层层涟漪。'.repeat(12) }),
    });
    await put('user/detail?id=51000', {
      user: art(41000).user,
      profile: { region: '', gender: '', webpage: '', twitter_url: '', background_image_url: '' },
    });
    await put('user/illusts?id=51000', { illusts: [art(41000)], has_more: false });
    await put('illust/search?word=lake', { illusts: [art(41000)], has_more: false });
    await put('illust/rank?mode=week_rookie&date=2025-05-17', {
      date: '2025-05-17',
      has_more: false,
      illusts: [art(41000)],
    });
    const values = sqlite
      .prepare('SELECT slot,hash,quote(digest) AS name,quote(body) AS bytes FROM api_snapshots')
      .all();
    if (values.length !== 7) throw new Error('Unexpected collision between SSR fixtures');
    const directory = JSON.stringify({ settings: { registration: true, internal: 'private-field' } });
    return [
      "INSERT OR REPLACE INTO site_config (revision,payload) VALUES (12,'" + directory + "');",
      // These tables belong to the isolated browser-test database. Reset
      // them between suites, leaving rate limits active within each run.
      'DELETE FROM announcements;',
      'DELETE FROM auth_limits;',
      'DELETE FROM login_challenges;',
      'DELETE FROM api_snapshots;',
      'DELETE FROM art_cards;',
      'DELETE FROM art_topics;',
      // A denial from an earlier run outlives the snapshots. Re-seed only
      // the synthetic ranking and recommendation IDs in this isolated D1.
      'DELETE FROM art_withdrawals WHERE id BETWEEN 41000 AND 41023 OR id IN (42000,42001);',
      ...values.map(
        (r) =>
          'INSERT INTO api_snapshots (slot,hash,digest,body) VALUES (' +
          [r.slot, r.hash, r.name, r.bytes].join(',') +
          ');',
      ),
    ].join('\n');
  } finally {
    sqlite.close();
  }
}
