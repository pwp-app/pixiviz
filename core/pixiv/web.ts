import { array, isObject, plain, positive, record, type Mode } from '../contracts';
import { Failure, type ReadOptions } from '../http';
import { animation, artwork, denied, gallery, invalidUpstream, profile } from './normalize';
import { type Query } from './query';
import { riskyTag, restricted } from '../safety/metadata';
import { getJson, type Result } from './upstream';

const webModes: Record<Mode, string> = {
  day: 'daily',
  week: 'weekly',
  month: 'monthly',
  day_male: 'male',
  day_female: 'female',
  week_rookie: 'rookie',
  week_original: 'original',
};

function asDate(date: unknown) {
  return plain(date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
}

export async function fetchWeb(q: Query, env: ReadOptions): Promise<Result> {
  const { word, id, page, mode, date } = q;
  const source = 'web';
  const rejected: number[] = [];
  const get = async (path: string, params: Record<string, string | string[]> = {}) => {
    const url = new URL('https://www.pixiv.net/' + path);
    for (const [key, value] of Object.entries(params)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item) url.searchParams.append(key, item);
      }
    }
    return getJson(env, url, {
      headers: {
        Referer: 'https://www.pixiv.net/',
        Accept: 'application/json',
        'Accept-Language': 'zh-CN,ja;q=0.9',
      },
    });
  };
  const ajax = async (path: string, params: Record<string, string | string[]> = {}) => {
    const result = await get('ajax/' + path, { ...params, lang: 'zh' });
    if (!result.body) return invalidUpstream();
    return result.body;
  };
  const allWorks = async () => {
    const result = await ajax('user/' + id + '/profile/all');
    if (!isObject(result) || !result.illusts) return invalidUpstream();
    return result;
  };
  switch (q.route) {
    case 'illust/rank': {
      if (page > 10) return { data: gallery([], false), source };
      const result = await get('ranking.php', {
        mode: webModes[mode],
        format: 'json',
        date: date.replaceAll('-', ''),
        p: String(page),
        content: ['day', 'week', 'month', 'week_rookie'].includes(mode) ? 'illust' : '',
      });
      const data = gallery(result.contents, !!result.next, (page - 1) * 50, asDate(result.date), rejected);
      return { data, source, rejected };
    }
    case 'illust/search': {
      const result = record(
        await ajax('search/artworks/' + encodeURIComponent(word), {
          word,
          mode: 'safe',
          p: String(page),
          order: 'date_d',
          s_mode: { tag: 's_tag', exact: 's_tag_full', text: 's_tc' }[q.target],
        }),
      );
      const works = record(result.illustManga);
      if (restricted(works)) return denied();
      return {
        data: gallery(works.data, page < positive(works.lastPage), undefined, undefined, rejected),
        source,
        rejected,
      };
    }
    case 'illust/detail':
    case 'ugoira/meta': {
      const detail = record(await ajax('illust/' + id));
      if (positive(detail.id) !== Number(id)) return invalidUpstream();
      const illust = artwork(detail);
      if (!illust) return denied();
      if (q.route === 'ugoira/meta') {
        if (illust.type !== 'ugoira') throw new Failure(404, 'not_found');
        return {
          data: animation(await ajax('illust/' + id + '/ugoira_meta'), Number(id)),
          source,
          subject: illust,
        };
      }
      if (illust.page_count > 1) {
        const pages = await ajax('illust/' + id + '/pages');
        if (!Array.isArray(pages) || pages.length !== illust.page_count) return invalidUpstream();
        const withPages = artwork(detail, pages);
        if (!withPages) return denied();
        illust.meta_pages = withPages.meta_pages;
      }
      return { data: { illust }, source };
    }
    case 'illust/related': {
      const result = record(await ajax('illust/' + id + '/recommend/init', { limit: '30' }));
      const ids = array(result.nextIds).map(positive).filter(Boolean);
      if (page === 1)
        return {
          data: gallery(result.illusts, !!ids.length, undefined, undefined, rejected),
          source,
          rejected,
        };
      const offset = (page - 2) * 30;
      const selected = ids.slice(offset, offset + 30).map(String);
      if (!selected.length) return { data: gallery([], false), source };
      const related = record(await ajax('illust/recommend/illusts', { 'illust_ids[]': selected }));
      return {
        data: gallery(related.illusts, ids.length > offset + 30, undefined, undefined, rejected),
        source,
        rejected,
      };
    }
    case 'user/detail': {
      const [user, counts] = await Promise.all([
        ajax('user/' + id, { full: '1' }),
        allWorks().catch(() => undefined),
      ]);
      const data = profile(user, counts);
      if (data.user.id !== Number(id)) return invalidUpstream();
      return { data, source, rejected };
    }
    case 'user/illusts': {
      const result = await allWorks();
      const ids = [...Object.keys(record(result.illusts)), ...Object.keys(record(result.manga))]
        .map(positive)
        .filter(Boolean)
        .sort((a, b) => b - a);
      const selected = ids.slice((page - 1) * 30, page * 30).map(String);
      if (!selected.length) return { data: gallery([], false), source };
      const items = record(
        await ajax('user/' + id + '/profile/illusts', {
          'ids[]': selected,
          work_category: 'illustManga',
          is_first_page: page === 1 ? '1' : '0',
        }),
      );
      if (!isObject(items.works)) return invalidUpstream();
      const works = record(items.works);
      return {
        data: gallery(
          selected.map((key) => works[key]),
          ids.length > page * 30,
          undefined,
          undefined,
          rejected,
        ),
        source,
        rejected,
      };
    }
    case 'user/search': {
      if (!/^[1-9]\d{0,14}$/.test(word)) throw new Failure(503, 'artist_search_requires_auth');
      if (page > 1) return { data: { user_previews: [], has_more: false }, source };
      const { user } = profile(await ajax('user/' + word));
      return { data: { user_previews: [{ user, illusts: [] }], has_more: false }, source };
    }
    case 'search/suggestions': {
      const result = await get('rpc/cps.php', { keyword: word, lang: 'zh' });
      if (!Array.isArray(result.candidates)) return invalidUpstream();
      const names = result.candidates
        .filter((row) => !riskyTag(row))
        .map((row) => plain(record(row).tag_name, 100));
      return { data: [...new Set(names.filter(Boolean))].slice(0, 10), source };
    }
  }
}
