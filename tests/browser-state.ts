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
    const values = sqlite
      .prepare('SELECT slot,hash,quote(digest) AS name,quote(body) AS bytes FROM api_snapshots')
      .all();
    if (values.length !== 3) throw new Error('Unexpected collision between SSR fixtures');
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
