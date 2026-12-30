import { publishedDirectory } from '#lib/server/directory.ts';
import type { RequestHandler } from './$types';

const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, X-JinDan-Version, X-JinDan-Timestamp, X-JinDan-Sign, X-Jindan-Local-Version, X-Jindan-Local-Create-Time',
  'cache-control': 'public, max-age=0, s-maxage=30, must-revalidate',
  'x-content-type-options': 'nosniff',
};

export const GET: RequestHandler = async ({ url }) => {
  const directory = await publishedDirectory(url);
  return Response.json({ code: 0, data: directory }, { headers });
};
export const OPTIONS: RequestHandler = () => new Response(null, { status: 204, headers });
// v1 clients still using the Webpack loader never receive a script manifest.
export const POST: RequestHandler = () =>
  Response.json(
    {
      code: 0,
      data: {
        version: 1,
        replacement: { enabled: false },
      },
    },
    { headers },
  );
