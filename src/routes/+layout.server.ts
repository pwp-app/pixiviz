import { redirect } from '@sveltejs/kit';
import { getBoot } from '#lib/server/directory.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ request, url }) => {
  const boot = await getBoot();
  if (
    boot.directory.settings.antiShare &&
    url.pathname !== '/anti-share' &&
    /MicroMessenger|\bQQ\//i.test(request.headers.get('user-agent') || '')
  )
    redirect(307, '/anti-share');
  return { boot };
};
