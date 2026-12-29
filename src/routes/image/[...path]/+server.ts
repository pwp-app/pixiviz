import { waitUntil } from 'cloudflare:workers';
import { previews } from '#core/image/cache.ts';
import { imageProxy } from '#core/image/handler.ts';
import { bindings } from '#lib/server/bindings.ts';
import { mediaVerdict } from '#lib/server/media-verdict.ts';
import type { RequestHandler } from './$types';

const cache = previews(waitUntil);

export const GET: RequestHandler = ({ request }) =>
  imageProxy(request, {
    previews: cache,
    ALLOWED_ORIGINS: bindings.ALLOWED_ORIGINS,
    mediaVerdict: (id, path) => mediaVerdict(bindings, id, path),
  });
export const HEAD = GET;
export const OPTIONS = GET;
