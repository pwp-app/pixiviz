import { type Payload, positive, plain, record } from '../contracts';
import { riskyTag } from '../safety/metadata';
import { Failure, failure } from '../http';
import { animation, artwork, denied, gallery, invalidUpstream, previews, profile } from './normalize';
import type { Query } from './query';
import { accessToken, appHeaders, withPixivAccount, type Credentials } from './token';
import { getJson, type Result } from './upstream';

export function appUrl(q: Query) {
  const { route, page, word, date, mode, id, target } = q;
  const offset = (page - 1) * (route === 'user/search' ? 10 : 30);
  function url(path: string, params: Record<string, string | number>) {
    const result = new URL('https://app-api.pixiv.net/' + path);
    for (const [key, value] of Object.entries({ ...params, filter: 'for_ios' })) {
      if (value !== '') result.searchParams.set(key, String(value));
    }
    return result;
  }
  switch (route) {
    case 'illust/rank':
      return url('v1/illust/ranking', { mode, date, offset });
    case 'illust/detail':
      return url('v1/illust/detail', { illust_id: id });
    case 'illust/related':
      return url('v2/illust/related', { illust_id: id, offset });
    case 'illust/search':
      return url('v1/search/illust', {
        word,
        offset,
        search_target: {
          text: 'title_and_caption',
          tag: 'partial_match_for_tags',
          exact: 'exact_match_for_tags',
        }[target],
      });
    case 'user/detail':
      return url('v1/user/detail', { user_id: id });
    case 'user/illusts':
      return url('v1/user/illusts', { user_id: id, offset });
    case 'user/search':
      return url('v1/search/user', { word, offset });
    case 'ugoira/meta':
      return url('v1/ugoira/metadata', { illust_id: id });
    case 'search/suggestions':
      return url('v2/search/autocomplete', { word, merge_plain_keyword_results: 'true' });
  }
}

function normalize(q: Query, result: Record<string, unknown>, rejected?: number[]): Payload {
  switch (q.route) {
    case 'search/suggestions': {
      if (!Array.isArray(result.tags)) return invalidUpstream();
      const names = result.tags
        .filter((row) => !riskyTag(row))
        .map((row) => plain(record(row).name, 100));
      return [...new Set(names.filter(Boolean))].slice(0, 10);
    }
    case 'illust/detail': {
      if (!result.illust) return invalidUpstream();
      const illust = artwork(result.illust);
      if (!illust) return denied();
      if (illust.id !== positive(q.id)) return invalidUpstream();
      return { illust };
    }
    case 'illust/rank':
      return gallery(result.illusts, !!result.next_url, (q.page - 1) * 30, q.date || undefined, rejected);
    case 'user/search':
      return { user_previews: previews(result.user_previews, rejected), has_more: !!result.next_url };
    case 'user/detail': {
      const user = profile(result);
      if (user.user.id !== positive(q.id)) return invalidUpstream();
      return user;
    }
    case 'ugoira/meta':
      return animation(result, Number(q.id));
    default:
      return gallery(result.illusts, !!result.next_url, undefined, undefined, rejected);
  }
}

export async function fetchApp(q: Query, env: Credentials): Promise<Result> {
  return withPixivAccount(env, (selected) => fetchWithAccount(q, selected));
}

async function fetchWithAccount(q: Query, env: Credentials): Promise<Result> {
  let token = await accessToken(env);
  let refreshed = false;
  const call = async (query: Query) => {
    const send = () =>
      getJson(
        env,
        appUrl(query),
        {
          headers: { ...appHeaders(env), Authorization: 'Bearer ' + token },
        },
        true,
      );
    try {
      return await send();
    } catch (cause) {
      const error = failure(cause);
      if (refreshed || error.code !== 'authorization_expired') throw error;
      refreshed = true;
      token = await accessToken(env, token);
      return send();
    }
  };
  if (q.route === 'ugoira/meta') {
    const detail: Query = { ...q, route: 'illust/detail' };
    const result = normalize(detail, await call(detail));
    if (!('illust' in result) || result.illust.type !== 'ugoira') throw new Failure(404, 'not_found');
    return { data: normalize(q, await call(q)), source: 'app', subject: result.illust };
  }
  const rejected: number[] = [];
  return { data: normalize(q, await call(q), rejected), source: 'app', rejected };
}
