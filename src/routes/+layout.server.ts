import { redirect } from '@sveltejs/kit';
import { bindings } from '#lib/server/bindings.ts';
import { publicSource } from '#lib/server/public-node.ts';
import { getBoot, siteOrigin } from '#lib/server/directory.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ request, url }) => {
  const boot = await getBoot();
  if (
    boot.directory.settings.antiShare &&
    url.pathname !== '/anti-share' &&
    /MicroMessenger|\bQQ\//i.test(request.headers.get('user-agent') || '')
  )
    redirect(307, '/anti-share');
  // Only a currently granted, pinned node can be reached via the Worker.
  // Manual choices and unpinned directory entries remain direct.
  if (bindings.ARTWORKS && bindings.API_STORAGE !== 'off') {
    boot.directory.viaSite = publicSource(bindings.PUBLIC_NODE, boot.directory, url)?.origin;
  }
  return { boot, siteOrigin: siteOrigin(boot.directory, url) };
};
