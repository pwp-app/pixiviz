import { array, isObject, plain, positive, record, type Mode } from '../contracts';
import { Failure, type ReadOptions } from '../http';
import { animation, artwork, denied, gallery, invalidUpstream, profile, suggestions } from './normalize';
import { type Query } from './query';
import { risky, restricted } from '../safety/metadata';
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
      if (!Array.isArray(result.contents)) return invalidUpstream();
      let contents: unknown[] = result.contents;
      // Public ranking.php omits sanity_level (sl), captions and visibility
      // flags, so suggestive (sl 4/6) or unlisted works would otherwise pass
      // ranking and fail with 403 filtered on detail. Batch-check summaries.
      const unverified = contents.slice(0, 100).flatMap((entry) => {
        if (!isObject(entry)) return [];
        const workId = positive(entry.illust_id ?? entry.id);
        if (!workId) return [];
        if (risky(entry)) {
          rejected.push(workId);
          return [];
        }
        return entry.sl == null && entry.sanity_level == null && entry.sanityLevel == null
          ? [String(workId)]
          : [];
      });
      if (unverified.length) {
        const uniqueIds = [...new Set(unverified)];
        const batches = [];
        for (let i = 0; i < uniqueIds.length; i += 25) {
          batches.push(ajax('illust/recommend/illusts', { 'illust_ids[]': uniqueIds.slice(i, i + 25) }));
        }
        const byId = new Map<number, Record<string, unknown>>();
        for (const rawBatch of await Promise.all(batches)) {
          const summaries = record(rawBatch);
          if (!Array.isArray(summaries.illusts)) return invalidUpstream();
          for (const summary of summaries.illusts) {
            if (!isObject(summary)) continue;
            const summaryId = positive(summary.id ?? summary.illust_id);
            if (summaryId) byId.set(summaryId, summary);
          }
        }
        contents = contents.slice(0, 100).flatMap((entry, idx) => {
          if (!isObject(entry)) return [entry];
          const workId = positive(entry.illust_id ?? entry.id);
          if (!workId || entry.sl != null || entry.sanity_level != null || entry.sanityLevel != null) {
            return [entry];
          }
          if (risky(entry)) {
            rejected.push(workId);
            return [];
          }
          const detail = byId.get(workId);
          if (!detail) return [];
          if (risky(detail)) {
            rejected.push(workId);
            return [];
          }
          const mergedTags = [
            ...array(record(entry.tags).tags ?? entry.tags),
            ...array(record(detail.tags).tags ?? detail.tags),
          ];
          return [
            {
              ...entry,
              ...detail,
              illust_id: workId,
              rank: positive(entry.rank) || (page - 1) * 50 + idx + 1,
              view_count: entry.view_count ?? detail.viewCount,
              rating_count: entry.rating_count ?? detail.likeCount,
              illust_upload_timestamp: entry.illust_upload_timestamp,
              illust_content_type: entry.illust_content_type,
              tags: mergedTags,
            },
          ];
        });
      }
      const data = gallery(contents, !!result.next, (page - 1) * 50, asDate(result.date), rejected);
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
      return { data: suggestions(result.candidates, 'tag_name'), source };
    }
  }
}
