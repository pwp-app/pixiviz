import { modes, type Mode, type Route } from '../contracts';
import { Failure } from '../http';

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
  const word = (params.get('word') ?? params.get('keyword') ?? '').trim().normalize('NFC');
  if (keys.includes('word') || keys.includes('keyword')) {
    if (!word || word.length > 100 || /[\x00-\x1f\x7f]/.test(word) || word === '.' || word === '..')
      invalid();
  }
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
