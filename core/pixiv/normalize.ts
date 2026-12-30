import {
  array,
  isObject,
  plain,
  positive,
  record,
  safeLink,
  type Animation,
  type Artist,
  type Artwork,
  type Gallery,
  type Images,
  type Profile,
  type UserPreview,
} from '../contracts';
import { Failure } from '../http';
import { artworkId, imageUrl, illustrationUrl, portraitUrl, validBlurHash } from '../images';
import { filtered, searchTerm } from '../safety/filter';
import { risky, riskyTag, restricted, hasRating } from '../safety/metadata';

export function invalidUpstream(): never {
  throw new Failure(502, 'invalid_upstream');
}
export function denied(): never {
  throw new Failure(403, 'filtered');
}

export function suggestions(items: unknown, field?: 'name' | 'tag_name') {
  if (!Array.isArray(items)) return invalidUpstream();
  const names = new Set<string>();
  for (const item of items.slice(0, 100)) {
    const raw = field ? record(item)[field] : item;
    const term = typeof raw === 'string' ? searchTerm(raw) : '';
    if (term && !riskyTag(item)) names.add(term);
    if (names.size === 10) break;
  }
  return [...names];
}

function description(value: unknown) {
  return plain(value, 6000)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function count(value: unknown) {
  return value === 0 ? 0 : positive(value) || undefined;
}

export function artist(value: unknown): Artist | null {
  const row = record(value);
  const id = positive(row.userId ?? row.user_id ?? row.id);
  const name = plain(row.userName ?? row.user_name ?? row.name, 100);
  const account = plain(row.pixivId ?? row.userAccount ?? row.account, 100);
  const picture =
    record(row.profile_image_urls).medium ??
    row.imageBig ??
    row.image ??
    row.profile_img ??
    row.profileImageUrl ??
    Object.values(record(row.userIllusts))
      .map((work) => record(work).profileImageUrl)
      .find(Boolean);
  if (!id || !name || restricted(row) || filtered(name) || filtered(account)) return null;
  return { id, name, account, profile_image_urls: { medium: portraitUrl(picture) } };
}

export function profile(value: unknown, counts?: Record<string, unknown>): Profile {
  const data = record(value);
  const raw = record(data.user ?? value);
  const user = artist(raw);
  if (restricted(data) || restricted(data.profile) || restricted(raw) || risky(raw)) return denied();
  if (!user) return invalidUpstream();
  user.comment = description(raw.comment);
  if (filtered(user.comment)) return denied();
  const details = record(data.profile ?? value);
  const social = record(details.social);
  if (
    [
      details.region,
      record(details.region).name,
      details.gender,
      record(details.gender).name,
      details.webpage,
      details.twitter_url,
      record(social.twitter).url,
    ].some((v) => typeof v === 'string' && filtered(v))
  )
    return denied();
  return {
    user,
    profile: {
      region: plain(record(details.region).name ?? details.region, 80),
      gender: plain(record(details.gender).name ?? details.gender, 16),
      webpage: safeLink(details.webpage),
      twitter_url: safeLink(details.twitter_url ?? record(social.twitter).url),
      background_image_url: portraitUrl(details.background_image_url ?? record(details.background).url),
      total_illusts: counts ? Object.keys(record(counts.illusts)).length : count(details.total_illusts),
      total_manga: counts ? Object.keys(record(counts.manga)).length : count(details.total_manga),
      total_novels: counts ? Object.keys(record(counts.novels)).length : count(details.total_novels),
    },
  };
}

function images(id: number, value: unknown, fallback?: unknown, hash?: unknown): Images {
  const row = record(value);
  const blurhash = row.blurhash ?? hash;
  const resolve = (v: unknown) => illustrationUrl(v, id);
  const url = resolve(fallback);
  // Public search returns square crops. Ask pximg for its regular master
  // thumbnail to preserve the actual composition in a variable-height grid.
  const thumb = url
    .replace(
      /^https:\/\/i\.pximg\.net\/c\/[^/]+\/(?:custom-thumb|img-master)\//,
      'https://i.pximg.net/c/480x960/img-master/',
    )
    .replace(/_(?:custom|square)1200\.\w+$/, '_master1200.jpg');
  const medium = resolve(row.medium ?? row.small) || thumb || resolve(row.regular ?? row.large);
  // App API `large` uses `/c/600x1200_90.../img-master/`, capping landscape
  // pieces to 600px wide. Strip the crop prefix to serve the full 1200px master.
  const large = (resolve(row.regular ?? row.large) || medium)
    .replace(/^https:\/\/i\.pximg\.net\/c\/[^/]+\/img-master\//, 'https://i.pximg.net/img-master/')
    .replace(/_master1200\.webp$/i, '_master1200.jpg');
  return {
    medium,
    large,
    ...(validBlurHash(blurhash) ? { blurhash } : {}),
    square_medium: resolve(row.square_medium ?? row.thumb) || url || undefined,
    original: resolve(row.original) || undefined,
  };
}

export function artwork(value: unknown, pages?: unknown, rank?: number): Artwork | null {
  const row = record(value);
  const id = positive(row.illust_id ?? row.id);
  const user = artist(row.user ?? row);
  const title = plain(row.title, 250);
  const sl = Number(row.sanity_level ?? row.sl ?? 0);
  if (!id || !user || !title || !hasRating(row) || risky(row)) return null;
  const caption = description(row.caption ?? row.description ?? row.illustComment);
  const rawTags = array(record(row.tags).tags ?? row.tags);
  const tags = rawTags
    .slice(0, 40)
    .map((item) => {
      const tag = record(item);
      return {
        name: plain(tag.name ?? tag.tag ?? item, 100),
        translated_name:
          plain(tag.translated_name ?? record(tag.translation).zh ?? record(tag.translation).en, 100) ||
          undefined,
      };
    })
    .filter((tag) => tag.name);
  if (
    filtered(caption) ||
    tags.some(
      (tag) =>
        filtered(tag.name) ||
        filtered(tag.translated_name || '') ||
        ['尻', '漫画素材工坊', '描き方', 'お絵かきTIPS'].includes(tag.name),
    )
  )
    return null;
  const typeCode = String(row.illustType ?? row.illust_type ?? row.type);
  const type = ['ugoira', '2'].includes(typeCode)
    ? 'ugoira'
    : ['manga', '1'].includes(typeCode)
      ? 'manga'
      : 'illust';
  const image_urls = images(id, row.image_urls ?? row.urls, row.url, row.blurhash);
  if (!image_urls.medium || image_urls.medium.endsWith('.zip')) return null;
  const original =
    illustrationUrl(record(row.meta_single_page).original_image_url, id) || image_urls.original;
  const sourcePages = array(pages ?? row.meta_pages);
  if (sourcePages.slice(200).some(risky)) return denied();
  const meta_pages = sourcePages.slice(0, 200).map((item) => {
    const page = record(item);
    if (risky(page)) return denied();
    return {
      image_urls: images(id, page.image_urls ?? page.urls, undefined, page.blurhash),
      width: count(page.width),
      height: count(page.height),
    };
  });
  const timestamp = positive(row.illust_upload_timestamp);
  return {
    id,
    title,
    type,
    image_urls,
    user,
    caption,
    tags,
    width: positive(row.width) || 1,
    height: positive(row.height) || 1,
    page_count: positive(row.page_count ?? row.pageCount ?? row.illust_page_count) || meta_pages.length || 1,
    create_date:
      timestamp && timestamp < 1e11
        ? new Date(timestamp * 1000).toISOString()
        : plain(row.create_date ?? row.createDate, 40),
    total_view: count(row.total_view ?? row.viewCount ?? row.view_count),
    total_bookmarks: count(row.total_bookmarks ?? row.bookmarkCount),
    total_likes: count(row.total_likes ?? row.likeCount ?? row.rating_count),
    meta_single_page: { original_image_url: original || undefined },
    meta_pages,
    restrict: 0,
    x_restrict: 0,
    sanity_level: sl,
    rank: positive(row.rank) || rank,
    illust_ai_type: count(row.illust_ai_type ?? row.aiType),
  };
}

export function gallery(
  items: unknown,
  has_more: boolean,
  offset?: number,
  date?: string,
  rejected?: number[],
): Gallery {
  if (!Array.isArray(items)) return invalidUpstream();
  const seen = new Set<number>();
  const blocked = new Set<number>();
  // A conflicting duplicate after the display limit still withdraws an earlier entry.
  if (items.length > 2048) return invalidUpstream();
  for (const item of items.slice(100)) {
    const row = record(item);
    const id = positive(row.illust_id ?? row.id);
    if (id && risky(row)) {
      blocked.add(id);
      rejected?.push(id);
    }
  }
  const illusts = items.slice(0, 100).flatMap((item, index) => {
    const work = artwork(item, undefined, offset === undefined ? undefined : index + offset + 1);
    if (!work) {
      const row = record(item);
      const id = positive(row.illust_id ?? row.id);
      if (id && risky(item)) {
        rejected?.push(id);
        blocked.add(id);
      }
      return [];
    }
    if (seen.has(work.id) || (offset !== undefined && work.type !== 'illust')) return [];
    seen.add(work.id);
    return [work];
  });
  return { illusts: illusts.filter((work) => !blocked.has(work.id)), has_more, date };
}

export function previews(items: unknown, rejected?: number[]) {
  if (!Array.isArray(items)) return invalidUpstream();
  const denied = rejected ?? [];
  const result = items.slice(0, 50).flatMap((item): UserPreview[] => {
    const row = record(item);
    const user = artist(row.user);
    const works = gallery(array(row.illusts), false, undefined, undefined, denied).illusts;
    if (!user || risky(row)) return [];
    return [{ user, illusts: works.slice(0, 3) }];
  });
  if (denied.length) {
    const hidden = new Set(denied);
    for (const preview of result) preview.illusts = preview.illusts.filter((item) => !hidden.has(item.id));
  }
  return result;
}

export function animation(value: unknown, id?: number): Animation {
  if (!isObject(value)) return invalidUpstream();
  if (risky(value) || (value.ugoira_metadata != null && risky(value.ugoira_metadata))) return denied();
  const row = record(value.ugoira_metadata ?? value);
  const url = imageUrl(record(row.zip_urls).medium ?? row.originalSrc ?? row.src);
  const frames = array(row.frames);
  if (
    (id !== undefined && artworkId(url) !== id) ||
    !url.endsWith('.zip') ||
    !frames.length ||
    frames.length > 2000
  )
    return invalidUpstream();
  return {
    ugoira_metadata: {
      zip_urls: { medium: url },
      frames: frames.map((item) => {
        const frame = record(item);
        if (restricted(frame)) return denied();
        const file = plain(frame.file);
        if (!/^[a-z0-9_-]{1,100}\.(?:jpg|jpeg|png|webp)$/i.test(file)) return invalidUpstream();
        return { file, delay: Math.min(60000, positive(frame.delay) || 100) };
      }),
    },
  };
}
