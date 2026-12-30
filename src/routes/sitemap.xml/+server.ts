import { safeLink } from '#core/contracts.ts';
import { rankingPages } from '#lib/seo.ts';
import { bindings } from '#lib/server/bindings.ts';
import { publishedDirectory, siteOrigin } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  const directory = await publishedDirectory(url);
  const origin = siteOrigin(directory, url);
  // Stable entry points only. Avoid enumerating historical dates, user
  // libraries, searches or the changing, moderated gallery.
  const paths = [
    '/',
    '/?mode=week',
    '/?mode=month',
    ...rankingPages.map(({ path }) => path),
    '/about',
    '/privacy',
    '/tos',
  ];
  if (directory.settings.sponsor && safeLink(bindings.SPONSOR_API)) {
    paths.push('/sponsor', '/sponsor?all=1');
  }
  const entries = paths.map(
    (path) => '<url><loc>' + (origin + path).replaceAll('&', '&amp;') + '</loc></url>',
  );
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      entries.join('\n') +
      '\n</urlset>\n',
    { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=300' } },
  );
};
