import { modes, type Gallery, type Mode } from '#core/contracts.ts';

export const siteDescription =
  'Pixiviz 是独立运营的插画浏览与收藏网站。你可以按日、周、月浏览热门作品，发现画师，收藏喜欢的插画。';

// Do not rewrite a creator's name or title. Omit external branding from
// generated text, leaving the original content and source links intact.
export function shareText(input: string | undefined, fallback = '') {
  const text = input?.trim();
  return text && !/pixiv(?!iz)/i.test(text.normalize('NFKC')) ? text : fallback;
}

export function snippet(input: string, limit = 150) {
  const chars = Array.from(input.replace(/\s+/g, ' ').trim());
  return chars.length > limit
    ? chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd() + '…'
    : chars.join('');
}

export function rankingPath(mode: Mode, date = '') {
  const params = new URLSearchParams();
  if (mode !== 'day') params.set('mode', mode);
  if (date) params.set('date', date);
  return '/rank' + (params.size ? '?' + params : '');
}

export function rankingDate(date?: string) {
  return date &&
    /^20\d{2}-\d{2}-\d{2}$/.test(date) &&
    date >= '2007-09-10' &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
    ? date
    : '';
}

export const discovery = { day: '今日热门', week: '本周热门', month: '本月热门' };
export const rankingTitle = (mode: Mode) =>
  mode === 'day' || mode === 'week' || mode === 'month' ? '插画' + modes[mode] : modes[mode];
export const rankingPages = (Object.keys(modes) as Mode[]).map((mode) => ({
  title: rankingTitle(mode),
  path: rankingPath(mode),
}));
export const pages = {
  about: ['关于本站', '发现插画与画师'],
  privacy: ['隐私说明', '浏览记录与账号数据'],
  tos: ['服务条款', '作品授权与使用规则'],
  sponsor: ['发电名录', '本月支持者'],
  supporters: ['发电名录', '全部支持者'],
  collection: ['收藏夹', '收藏喜欢的作品'],
  history: ['浏览历史', '重温看过的作品'],
  search: ['作品搜索', '按标题或标签查找插画'],
  usearch: ['画师搜索', '按名称查找画师'],
  offline: ['离线浏览', '查看本机收藏与历史'],
  admin: ['公告管理', '站点管理'],
  restricted: ['访问受限', '当前分享入口已关闭'],
  maintenance: ['站点维护中', '请稍后再试'],
  error: ['页面暂不可用', '请检查链接或稍后再试'],
  artwork: ['作品详情', '查看插画与创作信息'],
  profile: ['画师主页', '发现画师的更多作品'],
} as const;

// Only reference works already shown in the public, server-rendered ranking.
// The first visible item can be #2 or lower after filtering.
export function rankingList(gallery: Gallery | null, origin: string) {
  if (!gallery || gallery.local_only) return;
  const elements = gallery.illusts.slice(0, 10).flatMap(({ id, rank, title, user }) => {
    if (!rank || !shareText(title) || !shareText(user.name)) return [];
    return [
      {
        '@type': 'ListItem',
        position: rank,
        item: {
          '@type': 'VisualArtwork',
          name: title,
          url: origin + '/pic/' + id,
          creator: {
            '@type': 'Person',
            name: user.name,
            ...(user.id && { url: origin + '/artist/' + user.id }),
          },
        },
      },
    ];
  });
  if (elements.length) return { '@type': 'ItemList', itemListElement: elements };
}
