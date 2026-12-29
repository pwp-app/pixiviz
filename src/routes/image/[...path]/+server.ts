import { waitUntil } from 'cloudflare:workers';
import { previews } from '#core/image/cache.ts';
import { imageProxy } from '#core/image/handler.ts';
import { bindings } from '#lib/server/bindings.ts';
import { mediaVerdict } from '#lib/server/media-verdict.ts';
import { getBoot } from '#lib/server/directory.ts';
import { publicSource } from '#lib/server/public-node.ts';
import type { RequestHandler } from './$types';

const cache = previews(waitUntil);

export const GET: RequestHandler = async ({ request, url }) => {
  const directory =
    bindings.PUBLIC_NODE && request.method !== 'OPTIONS' && url.pathname !== '/image/health'
      ? (await getBoot()).directory
      : undefined;
  const source = publicSource(bindings.PUBLIC_NODE, directory, url);
  const env = source ? { ...bindings, publicSource: source } : bindings;
  return imageProxy(request, {
    previews: cache,
    ALLOWED_ORIGINS: bindings.ALLOWED_ORIGINS,
    mediaVerdict: (id, path) => mediaVerdict(env, id, path),
    imageNode: source?.origin,
  });
};
export const HEAD = GET;
export const OPTIONS = GET;
