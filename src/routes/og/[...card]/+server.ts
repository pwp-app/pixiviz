import { waitUntil } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
import { modes, type Artwork, type Mode } from '#core/contracts.ts';
import { defaultCache } from '#core/edge.ts';
import { checkRate } from '#core/guard.ts';
import { problem } from '#core/http.ts';
import { imagePath, isDownloadPath } from '#core/images.ts';
import { readBytes, canConvert, type Bytes } from '#core/image/format.ts';
import { activePolicy } from '#core/pixiv/api.ts';
import { withdrawalLifetime } from '#core/pixiv/catalog.ts';
import { call } from '#lib/api.ts';
import { discovery, pages, rankingDate, rankingTitle, shareText, snippet } from '#lib/seo.ts';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
import { printable, renderCard, type Card } from '#lib/server/og-render.ts';
import { publicSource } from '#lib/server/public-node.ts';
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

type Descriptor = {
  card: Omit<Card, 'preview'>;
  previewPath?: string;
  ratio?: number;
  workId?: number;
  cacheable: boolean;
};

const inFlight = new Map<string, Promise<{ bytes: Bytes; cacheable: boolean }>>();

function coalesceRender(
  key: string,
  task: () => Promise<{ bytes: Bytes; cacheable: boolean }>,
): Promise<{ bytes: Bytes; cacheable: boolean }> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = task().finally(() => {
    if (inFlight.get(key) === pending) inFlight.delete(key);
  });
  inFlight.set(key, pending);
  return pending;
}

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

function previewSource(item: Artwork) {
  const path = imagePath(item.width >= 2 * item.height ? item.image_urls.large : item.image_urls.medium);
  if (!path || isDownloadPath(path)) return;
  return { path, ratio: item.width / item.height };
}

// The site proxy rechecks withdrawals. Do not substitute originals or fall
// back to the upstream image host when it rejects a preview.
async function thumbnail(request: typeof fetch, path: string, ratio: number) {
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
    return {
      preview: undefined,
      cacheable: response.status === 403 || response.status === 404,
      localOnly: false,
    };
  }
  const bytes = await readBytes(response.body, limit);
  const localOnly = response.headers.get('x-pixiviz-review') === 'local-only';
  if (canConvert(bytes, mime)) return { preview: { bytes, ratio }, cacheable: !localOnly, localOnly };
  return { preview: undefined, cacheable: true, localOnly };
}

async function isLocallyWithdrawn(id: number | undefined) {
  if (!id || !bindings.DB) return false;
  try {
    const row = await bindings.DB.prepare('SELECT 1 FROM art_withdrawals WHERE id=? AND checked>=?')
      .bind(id, Math.floor(Date.now() / 1000) - withdrawalLifetime)
      .first();
    return !!row;
  } catch {
    return false;
  }
}

async function resolveDescriptor(
  request: typeof fetch,
  url: URL,
  source: Source,
): Promise<{
  policy: string;
  descriptor?: Descriptor;
}> {
  const { directory } = await getBoot();
  let policy = 'default';
  try {
    policy = activePolicy({
      ...bindings,
      publicSource: publicSource(bindings.PUBLIC_NODE, directory, url, bindings.NODE_AUTH_SECRET),
    }).policy;
  } catch {
    // Keep rendering fallback cards even when provider bindings are misconfigured.
  }
  const { kind, id, mode, date, fallback } = source;
  const signal = AbortSignal.timeout(4500);
  if (kind === 'artist' && id) {
    const [profile, works] = await Promise.all([
      call(request, directory, 'user/detail', { id }, signal),
      call(request, directory, 'user/illusts', { id }, signal).catch(() => undefined),
    ]);
    if (!profile.value) return { policy };
    const { user, profile: details } = profile.value;
    const work = works?.value?.illusts.find((item) => item.user.id === user.id);
    if (work && (await isLocallyWithdrawn(work.id))) return { policy };
    const count = (details.total_illusts || 0) + (details.total_manga || 0);
    const title = work && printable(shareText(work.title), '');
    const credit = title
      ? '《' + snippet(title, count ? 8 : 14) + '》'
      : work
        ? '作品 ID  ' + work.id
        : '画师 ID  ' + user.id;
    const preview = work && previewSource(work);
    return {
      policy,
      descriptor: {
        card: {
          section: '画师主页',
          title: snippet(printable(shareText(user.name), '画师 ' + user.id), 36),
          subtitle: shareText(user.account) ? '@' + user.account : 'ID ' + user.id,
          note: count ? count + ' 件作品  /  ' + credit : credit,
          icon: 'User',
        },
        previewPath: preview?.path,
        ratio: preview?.ratio,
        workId: work?.id,
        cacheable: !works?.value?.local_only,
      },
    };
  }
  const feed = mode
    ? await call(request, directory, 'illust/rank', { mode, date: date || '' }, signal)
    : undefined;
  const item = mode
    ? feed?.value?.illusts[0]
    : id
      ? (await call(request, directory, 'illust/detail', { id }, signal)).value?.illust
      : undefined;
  if (!item || (await isLocallyWithdrawn(item.id))) return { policy };
  const type = { illust: '插画', manga: '漫画', ugoira: '动图' }[item.type];
  const section = mode ? fallback.title : kind === 'home' ? fallback.subtitle : type + '作品';
  const title = printable(shareText(item.title), '');
  const credit = title ? '作品 ID  ' + item.id : '画师 ID  ' + item.user.id;
  const note = mode
    ? [item.rank && '第 ' + item.rank + ' 名', date].filter(Boolean).join('    /    ')
    : credit + (item.page_count > 1 ? '    /    ' + item.page_count + ' P' : '');
  const preview = previewSource(item);
  return {
    policy,
    descriptor: {
      card: {
        section,
        title: snippet(title || '作品 #' + item.id, 36),
        subtitle: snippet(printable(shareText(item.user.name), '画师 ' + item.user.id), 28),
        icon: mode ? 'Chart' : kind === 'home' ? 'Compass' : 'Picture',
        note: note || credit,
      },
      previewPath: preview?.path,
      ratio: preview?.ratio,
      workId: item.id,
      cacheable: !feed?.value?.local_only,
    },
  };
}

async function renderBytes(card: Card) {
  try {
    return await renderCard(card);
  } catch (error) {
    if (!card.preview) throw error;
    return renderCard({ ...card, preview: undefined });
  }
}

export const GET: RequestHandler = async ({ params, url, fetch, getClientAddress }) => {
  const source = !url.search && params.card.endsWith('.png') && parse(params.card.slice(0, -4));
  if (!source) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  let client = '';
  try {
    client = getClientAddress();
  } catch {
    /* anonymous internal fetch */
  }
  try {
    checkRate('og', client, 60);
  } catch (error) {
    return problem(error);
  }

  const cache = defaultCache();
  const dynamic = !!(source.id || source.mode);
  if (!dynamic) {
    const cacheKey = url.origin + '/_pixiviz/cache/og/2/' + params.card;
    const hit = await cache?.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
    try {
      checkRate('og-render', client, 20);
    } catch (error) {
      return problem(error);
    }
    const { bytes } = await coalesceRender(cacheKey, async () => ({
      bytes: await renderBytes(source.fallback),
      cacheable: true,
    }));
    const response = new Response(bytes, {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=86400',
        'x-robots-tag': 'noindex',
      },
    });
    if (cache) waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
    return response;
  }

  // Re-evaluate metadata and withdrawal status on every dynamic request and
  // keep HTTP responses uncached externally, while reusing rendered PNG bytes
  // in the local edge cache when the approved card inputs have not changed.
  const resolved = await resolveDescriptor(fetch, url, source).catch(() => ({
    policy: 'default',
    descriptor: undefined,
  }));
  const descriptor = resolved.descriptor;
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        resolved.policy,
        descriptor ? descriptor.card : source.fallback,
        descriptor?.previewPath || '',
        descriptor?.ratio || 0,
      ]),
    )
    .digest('hex');
  const dynamicCacheKey = url.origin + '/_pixiviz/cache/og-card/1/' + digest + '.png';
  const hit = await cache?.match(dynamicCacheKey).catch(() => undefined);
  if (hit?.status === 200 && hit.body) {
    return new Response(hit.body, {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex',
      },
    });
  }

  try {
    checkRate('og-render', client, 20);
  } catch (error) {
    return problem(error);
  }

  const { bytes, cacheable } = await coalesceRender(dynamicCacheKey, async () => {
    if (!descriptor) {
      return { bytes: await renderBytes(source.fallback), cacheable: true };
    }
    const loaded =
      descriptor.previewPath && descriptor.ratio
        ? await thumbnail(fetch, descriptor.previewPath, descriptor.ratio).catch(() => ({
            preview: undefined,
            cacheable: false,
            localOnly: false,
          }))
        : { preview: undefined, cacheable: true, localOnly: false };
    const bytes = await renderBytes({ ...descriptor.card, preview: loaded.preview });
    return { bytes, cacheable: descriptor.cacheable && loaded.cacheable && !loaded.localOnly };
  });

  if (cache && cacheable) {
    const stored = new Response(bytes, {
      headers: {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=600',
      },
    });
    waitUntil(cache.put(dynamicCacheKey, stored).catch(() => {}));
  }

  return new Response(bytes, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  });
};
