import { error } from '@sveltejs/kit';
import { cookieName, isAdmin } from '#lib/server/account.ts';
import { bindings } from '#lib/server/bindings.ts';
import type { PageServerLoad } from './$types';

// The HTML contains no announcement drafts or account details. Client API
// access additionally requires the device proof stored on this browser.
export const load: PageServerLoad = async ({ cookies, url }) => {
  if (!(await isAdmin(bindings.DB, cookies.get(cookieName(url))))) error(403, 'admin_required');
  return {};
};
