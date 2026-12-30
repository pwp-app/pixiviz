import { waitUntil } from 'cloudflare:workers';
import { modes, type Artwork, type Mode } from '#core/contracts.ts';
import { defaultCache } from '#core/edge.ts';
import { imagePath, isDownloadPath } from '#core/images.ts';
import { readBytes, canConvert } from '#core/image/format.ts';
import { call } from '#lib/api.ts';
import { discovery, pages, rankingDate, rankingTitle, shareText, snippet } from '#lib/seo.ts';
import { getBoot } from '#lib/server/directory.ts';
import { printable, renderCard, type Card } from '#lib/server/og-render.ts';
import type { RequestHandler } from './$types';

const icons: Record<keyof typeof pages, Card['icon']> = {
  about: 'Compass',
  privacy: 'Shield',
  tos: 'File',
  sponsor: 'Heart',
  supporters: 'Heart',
  history: 'History',
  collection: 'Heart',
  search: 'Search',
  usearch: 'User',
  profile: 'User',
  artwork: 'Picture',
  maintenance: 'Settings',
  restricted: 'Lock',
  offline: 'Offline',
  admin: 'Settings',
  error: 'Offline',
};

function pageCard(key: keyof typeof pages): Card {
  const [title, subtitle] = pages[key];
  return { title, subtitle, icon: icons[key] };
}

type Source = {
  fallback: Card;
  kind?: 'pic' | 'artist' | 'home' | 'rank';
  id?: string;
  mode?: Mode;
  date?: string;
};

// Only IDs, recognized modes and calendar dates reach the renderer. Never
// accept free-form card text, artwork URLs, search terms or library state.
function parse(key: string): Source | undefined {
  if (Object.hasOwn(pages, key)) return { fallback: pageCard(key as keyof typeof pages) };
  const detail = /^(pic|artist)\/([1-9]\d{0,14})$/.exec(key);
  if (detail)
    return {
      kind: detail[1] === 'pic' ? 'pic' : 'artist',
      id: detail[2],
      fallback: pageCard(detail[1] === 'pic' ? 'artwork' : 'profile'),
    };
  const home = /^home\/(day|week|month)(?:\/([1-9]\d{0,14}))?$/.exec(key);
  if (home) {
    const subtitle = discovery[home[1] as keyof typeof discovery];
    return { kind: 'home', id: home[2], fallback: { title: '发现插画', subtitle, icon: 'Compass' } };
  }
  const rank = /^rank\/([a-z_]+)(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(key);
  if (!rank || !Object.hasOwn(modes, rank[1]) || (rank[2] && !rankingDate(rank[2]))) return;
  const mode = rank[1] as Mode;
  const date = rank[2] || '';
  return {
    kind: 'rank',
    mode,
    date,
    fallback: { title: rankingTitle(mode), subtitle: date || '最新排行榜', icon: 'Chart' },
  };
}

// The site proxy rechecks withdrawals. Do not substitute originals or fall
// back to the upstream image host when it rejects a preview.
async function thumbnail(request: typeof fetch, item: Artwork) {
  const path = imagePath(item.width >= 2 * item.height ? item.image_urls.large : item.image_urls.medium);
  if (!path || isDownloadPath(path)) return;
  const response = await request('/image' + path, {
    credentials: 'omit',
    redirect: 'manual',
    signal: AbortSignal.timeout(2500),
  });
  const mime = response.headers.get('content-type')?.split(';')[0];
  const limit = 1024 * 1024;
  if (
    response.status !== 200 ||
    !response.body ||
    !mime ||
    Number(response.headers.get('content-length')) > limit
  ) {
    void response.body?.cancel();
    return;
  }
  const bytes = await readBytes(response.body, limit);
  if (canConvert(bytes, mime)) return { bytes, ratio: item.width / item.height };
}

async function contentCard(request: typeof fetch, source: Source): Promise<Card | undefined> {
  const { directory } = await getBoot();
  const { kind, id, mode, date, fallback } = source;
  const signal = AbortSignal.timeout(4500);
  const preview = (item: Artwork) => thumbnail(request, item).catch(() => undefined);
  if (kind === 'artist' && id) {
    const [profile, works] = await Promise.all([
      call(request, directory, 'user/detail', { id }, signal),
      call(request, directory, 'user/illusts', { id }, signal).catch(() => undefined),
    ]);
    if (!profile.value) return;
    const { user, profile: details } = profile.value;
    const work = works?.value?.illusts.find((item) => item.user.id === user.id);
    const count = (details.total_illusts || 0) + (details.total_manga || 0);
    const title = work && printable(shareText(work.title), '');
    const credit = title
      ? '《' + snippet(title, count ? 8 : 14) + '》'
      : work
        ? '作品 ID  ' + work.id
        : '画师 ID  ' + user.id;
    return {
      section: '画师主页',
      title: snippet(printable(shareText(user.name), '画师 ' + user.id), 36),
      subtitle: shareText(user.account) ? '@' + user.account : 'ID ' + user.id,
      note: count ? count + ' 件作品  /  ' + credit : credit,
      icon: 'User',
      preview: work && (await preview(work)),
    };
  }
  const item = mode
    ? (await call(request, directory, 'illust/rank', { mode, date: date || '' }, signal)).value?.illusts[0]
    : id && (await call(request, directory, 'illust/detail', { id }, signal)).value?.illust;
  if (!item) return;
  const type = { illust: '插画', manga: '漫画', ugoira: '动图' }[item.type];
  const section = mode ? fallback.title : kind === 'home' ? fallback.subtitle : type + '作品';
  const title = printable(shareText(item.title), '');
  const credit = title ? '作品 ID  ' + item.id : '画师 ID  ' + item.user.id;
  const note = mode
    ? [item.rank && '第 ' + item.rank + ' 名', date].filter(Boolean).join('    /    ')
    : credit + (item.page_count > 1 ? '    /    ' + item.page_count + ' P' : '');
  return {
    section,
    title: snippet(title || '作品 #' + item.id, 36),
    subtitle: snippet(printable(shareText(item.user.name), '画师 ' + item.user.id), 28),
    icon: mode ? 'Chart' : kind === 'home' ? 'Compass' : 'Picture',
    note: note || credit,
    preview: await preview(item),
  };
}

export const GET: RequestHandler = async ({ params, url, fetch }) => {
  const source = !url.search && params.card.endsWith('.png') && parse(params.card.slice(0, -4));
  if (!source) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  // Only generic templates can be cached. Re-evaluate every content card,
  // even for a historical ranking or a previously available work.
  const dynamic = !!(source.id || source.mode);
  const cache = dynamic ? undefined : defaultCache();
  const cacheKey = url.origin + '/_pixiviz/cache/og/2/' + params.card;
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;
  const card = dynamic ? await contentCard(fetch, source).catch(() => undefined) : undefined;
  let bytes;
  try {
    bytes = await renderCard(card ?? source.fallback);
  } catch (error) {
    if (!card?.preview) throw error;
    bytes = await renderCard({ ...card, preview: undefined });
  }
  const response = new Response(bytes, {
    headers: {
      'content-type': 'image/png',
      'cache-control': dynamic ? 'no-store' : 'public, max-age=86400',
      'x-robots-tag': 'noindex',
    },
  });
  if (cache) waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  return response;
};
