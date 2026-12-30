import { rankingPages, siteDescription } from '#lib/seo.ts';
import { publishedDirectory, siteOrigin } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  const origin = siteOrigin(await publishedDirectory(url), url);
  const link = (title: string, path: string) => `- [${title}](${origin}${path})`;
  // Keep this guide independent of visits, user profiles and mutable artwork.
  const guide = [
    '# Pixiviz',
    '',
    '> ' + siteDescription,
    '',
    '## 浏览插画',
    '',
    link('精选作品与热门插画', '/'),
    link('关于 Pixiviz', '/about') + '  了解如何查找作品、查看画师和同步收藏。',
    '',
    '## 插画排行榜',
    '',
    '榜单会随日期更新。引用排名时请注明榜单名称、页面显示的日期、作品名和画师，以作品卡片上的名次为准。',
    '',
    ...rankingPages.map(({ title, path }) => link(title, path)),
    '',
    '## 站点说明',
    '',
    link('隐私说明', '/privacy') + '  本机记录、账号同步和数据删除。',
    link('服务条款', '/tos') + '  作品署名、授权和使用规则。',
    '',
  ];
  return new Response(guide.join('\n'), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
};
