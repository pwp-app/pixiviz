import { restrictedBrowser, type PageBoot } from '#lib/directory.ts';
import { bindings } from '#lib/server/bindings.ts';
import { publicSource } from '#lib/server/public-node.ts';
import { getBoot, siteOrigin } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, url }) => {
  const boot = await getBoot();
  // Only a currently granted, pinned node can be reached via the Worker.
  // Manual choices and unpinned directory entries remain direct.
  if (bindings.ARTWORKS && bindings.API_STORAGE !== 'off') {
    boot.directory.viaSite = publicSource(bindings.PUBLIC_NODE, boot.directory, url)?.origin;
  }
  return Response.json(
    {
      boot,
      siteOrigin: siteOrigin(boot.directory, url),
      restricted: restrictedBrowser(boot.directory, request.headers.get('user-agent') || ''),
    } satisfies PageBoot,
    { headers: { 'cache-control': 'private, no-store' } },
  );
};
