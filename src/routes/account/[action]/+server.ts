import { waitUntil } from 'cloudflare:workers';
import { edgeCache } from '#core/edge.ts';
import type { RequestHandler } from './$types';
import { bindings } from '#lib/server/bindings.ts';
import { getBoot } from '#lib/server/directory.ts';
import { accountApi, cookieName } from '#lib/server/account.ts';

const handler: RequestHandler = async ({ cookies, url, request, getClientAddress, params }) => {
  const secure = url.protocol === 'https:';
  const name = cookieName(url);
  const { directory } = await getBoot();
  const result = await accountApi(
    {
      action: params.action,
      request,
      ip: (() => {
        try {
          return getClientAddress();
        } catch {
          return 'local';
        }
      })(),
      token: cookies.get(name),
      cookie: (value, maxAge) =>
        cookies.set(name, value, {
          path: '/',
          httpOnly: true,
          sameSite: 'strict',
          secure,
          maxAge,
        }),
    },
    bindings.DB,
    directory.settings,
    bindings,
  );
  if (result.ok && params.action === 'announcements' && request.method === 'POST') {
    await edgeCache(url.origin, waitUntil)?.delete('announcements');
  }
  return result;
};
export const POST = handler;
export const GET = handler;
export const PUT = handler;
