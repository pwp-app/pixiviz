import { waitUntil } from 'cloudflare:workers';
import { activePolicy } from '#core/pixiv/api.ts';
import { edgeCache } from '#core/edge.ts';
import { cacheSize, previews, type PreviewCache } from '#core/image/cache.ts';
import { imageProxy } from '#core/image/handler.ts';
import { withdraw } from '#core/pixiv/catalog.ts';
import { bindings } from '#lib/server/bindings.ts';
import { mediaVerdict } from '#lib/server/media-verdict.ts';
import { getBoot } from '#lib/server/directory.ts';
import { publicSource } from '#lib/server/public-node.ts';
import type { RequestHandler } from './$types';

let cache: PreviewCache | undefined;

export const GET: RequestHandler = async ({ request, url, getClientAddress }) => {
  cache ??= previews(waitUntil, { maxSize: cacheSize(bindings.IMAGE_CACHE_MAX_BYTES, true) });
  const directory =
    bindings.PUBLIC_NODE && request.method !== 'OPTIONS' && url.pathname !== '/image/health'
      ? (await getBoot()).directory
      : undefined;
  let client = '';
  try {
    client = getClientAddress();
  } catch {
    /* anonymous internal fetch */
  }
  const source = publicSource(bindings.PUBLIC_NODE, directory, url, bindings.NODE_AUTH_SECRET);
  const env = { ...bindings, waitUntil, publicSource: source, edge: edgeCache(url.origin, waitUntil) };
  return imageProxy(request, {
    previews: cache,
    ALLOWED_ORIGINS: bindings.ALLOWED_ORIGINS,
    NODE_AUTH_SECRET: bindings.NODE_AUTH_SECRET,
    PROBE_KEY: bindings.PROBE_KEY,
    client,
    mediaVerdict: (id, path) => mediaVerdict(env, id, path),
    onDeny: (id) => {
      waitUntil(withdraw(env.DB, [id]).catch(() => {}));
    },
    imageNode: source?.origin,
    imagePolicy: () => activePolicy(env).policy,
  });
};
export const HEAD = GET;
export const OPTIONS = GET;
