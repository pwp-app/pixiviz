import { checkRate, verifySource } from '#core/guard.ts';
import { problem } from '#core/http.ts';
import { restrictedBrowser, type PageBoot } from '#lib/directory.ts';
import { bindings } from '#lib/server/bindings.ts';
import { publicSource } from '#lib/server/public-node.ts';
import { getBoot, siteOrigin } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, url, getClientAddress }) => {
  try {
    const { trusted } = verifySource(request, url, bindings, 'same-origin');
    if (!trusted) {
      let client = '';
      try {
        client = getClientAddress();
      } catch {
        /* internal or local adapter call */
      }
      checkRate('boot', client, 60);
    }
  } catch (error) {
    return problem(error);
  }
  const rawBoot = await getBoot();
  // Only a currently granted, pinned node can be reached via the Worker.
  // Manual choices and unpinned directory entries remain direct.
  const viaSite =
    bindings.ARTWORKS && bindings.API_STORAGE !== 'off'
      ? publicSource(bindings.PUBLIC_NODE, rawBoot.directory, url, bindings.NODE_AUTH_SECRET)?.origin
      : undefined;
  const boot = viaSite ? { ...rawBoot, directory: { ...rawBoot.directory, viaSite } } : rawBoot;
  return Response.json(
    {
      boot,
      siteOrigin: siteOrigin(boot.directory, url),
      restricted: restrictedBrowser(boot.directory, request.headers.get('user-agent') || ''),
    } satisfies PageBoot,
    { headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } },
  );
};
