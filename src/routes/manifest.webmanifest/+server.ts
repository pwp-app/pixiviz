import { publishedDirectory } from '#lib/server/directory.ts';
import { originsForMigration } from '#lib/server/migration.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  const directory = await publishedDirectory(url);
  const { from, to, target, previous } = originsForMigration(directory, url.origin);
  return Response.json(
    {
      id: '/',
      name: 'Pixiviz',
      short_name: 'Pixiviz',
      description: '浏览、搜索并收藏喜爱的插画。',
      lang: 'zh-CN',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: '#ffffff',
      background_color: '#ffffff',
      icons: [192, 512].flatMap((size) =>
        ['', '-maskable'].map((variant) => ({
          src: '/icons/android-chrome' + variant + '-' + size + 'x' + size + '.png',
          sizes: size + 'x' + size,
          type: 'image/png',
          purpose: variant ? 'maskable' : 'any',
        })),
      ),
      shortcuts: [
        { name: '排行榜', url: '/rank' },
        { name: '收藏夹', url: '/collection' },
        { name: '浏览历史', url: '/history' },
      ],
      share_target: { action: '/open', method: 'GET', params: { text: 'text', url: 'url' } },
      ...(from && { migrate_from: previous.map((site) => ({ id: site + '/' })) }),
      ...(to && { migrate_to: { id: target + '/', install_url: target + '/' } }),
    },
    { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' } },
  );
};
