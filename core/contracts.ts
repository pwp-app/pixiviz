export const modes = {
  day: '日榜',
  week: '周榜',
  month: '月榜',
  day_male: '男性热门',
  day_female: '女性热门',
  week_rookie: '新人周榜',
  week_original: '原创周榜',
} as const;
export type Mode = keyof typeof modes;

export interface Artist {
  id: number;
  name: string;
  account: string;
  profile_image_urls: { medium: string };
  comment?: string;
}

export interface Images {
  medium: string;
  large: string;
  original?: string;
  square_medium?: string;
  blurhash?: string;
}

export interface Artwork {
  id: number;
  title: string;
  type: 'illust' | 'manga' | 'ugoira';
  image_urls: Images;
  user: Artist;
  caption: string;
  tags: { name: string; translated_name?: string }[];
  create_date: string;
  page_count: number;
  width: number;
  height: number;
  total_view?: number;
  total_bookmarks?: number;
  total_likes?: number;
  meta_single_page: { original_image_url?: string };
  meta_pages: { image_urls: Images; width?: number; height?: number }[];
  rank?: number;
  illust_ai_type?: number;
  restrict: 0;
  x_restrict: 0;
  sanity_level: number;
}

export interface Profile {
  user: Artist;
  profile: {
    region: string;
    gender: string;
    webpage: string;
    twitter_url: string;
    background_image_url: string;
    total_illusts?: number;
    total_manga?: number;
    total_novels?: number;
  };
}

export interface UserPreview {
  user: Artist;
  illusts: Artwork[];
}
export interface Gallery {
  illusts: Artwork[];
  has_more: boolean;
  local_only?: boolean;
  date?: string;
}
export interface Users {
  user_previews: UserPreview[];
  has_more: boolean;
  local_only?: boolean;
}
export interface Animation {
  ugoira_metadata: {
    zip_urls: { medium: string };
    frames: { file: string; delay: number }[];
  };
}

export interface Responses {
  'illust/rank': Gallery;
  'illust/search': Gallery;
  'illust/detail': { illust: Artwork };
  'illust/related': Gallery;
  'user/detail': Profile;
  'user/illusts': Gallery;
  'user/search': Users;
  'ugoira/meta': Animation;
  'search/suggestions': string[];
}
export type Route = keyof Responses;
export type Payload = Responses[Route];

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function record(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}
export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function positive(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return 0;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function plain(value: unknown, limit = 200) {
  return typeof value === 'string' ? value.slice(0, limit).trim() : '';
}

export function safeLink(value: unknown) {
  try {
    const url = new URL(plain(value, 1024));
    return url.protocol === 'https:' && !url.password && !url.username ? url.href : '';
  } catch {
    return '';
  }
}
