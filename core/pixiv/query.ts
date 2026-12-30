import { modes, type Mode, type Route } from '../contracts';
import { Failure } from '../http';
import { classify, REVIEW, searchTerm } from '../safety/filter';

const routes = {
  'illust/rank': ['mode', 'date', 'page', 'pageSize'],
  'illust/search': ['word', 'page', 'target'],
  'illust/detail': ['id'],
  'illust/related': ['id', 'page', 'local'],
  'user/detail': ['id'],
  'user/illusts': ['id', 'page'],
  'user/search': ['keyword', 'page'],
  'ugoira/meta': ['id'],
  'search/suggestions': ['keyword'],
} satisfies Record<Route, string[]>;

export interface Query {
  route: Route;
  local?: boolean;
  id: string;
  word: string;
  page: number;
  mode: Mode;
  date: string;
  target: 'text' | 'tag' | 'exact';
}

function invalid(): never {
  throw new Failure(400, 'invalid_parameters');
}

// Older nodes may return HTTP 200 after only local filtering. The same veto
// must apply to browser requests and SSR before Kit serializes the response.
export function incompleteSearchReview(word: string, headers: Headers) {
  return (
    !!word &&
    (headers.get('x-pixiviz-review') === 'local-only' || headers.get('x-pixiviz-cache') === 'stale') &&
    !!(classify(word) & REVIEW)
  );
}

export function parseQuery(url: URL): Query {
  const route = url.pathname.slice(4) as Route;
  if (!url.pathname.startsWith('/v1/') || !Object.hasOwn(routes, route)) throw new Failure(404, 'not_found');
  const keys: string[] = routes[route];
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!keys.includes(key) || params.getAll(key).length !== 1) invalid();
  }
  const id = params.get('id') ?? '';
  if (keys.includes('id') && !/^[1-9]\d{0,14}$/.test(id)) invalid();
  const word = searchTerm(params.get('word') ?? params.get('keyword') ?? '');
  if (!word && (keys.includes('word') || keys.includes('keyword'))) invalid();
  const page = params.get('page') ?? '1';
  if (!/^[1-9]\d{0,2}$/.test(page) || Number(page) > 100) invalid();
  if (params.has('local') && (params.get('local') !== '1' || page !== '1')) invalid();
  const mode = params.get('mode') ?? 'day';
  if (!Object.hasOwn(modes, mode)) invalid();
  const date = params.get('date') ?? '';
  if (
    date &&
    (!/^(19|20)\d{2}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)
  )
    invalid();
  const target = params.get('target') ?? 'text';
  if (target !== 'text' && target !== 'tag' && target !== 'exact') invalid();
  return {
    route,
    local: params.has('local') || undefined,
    id,
    word,
    page: Number(page),
    mode: mode as Mode,
    date,
    target,
  };
}
