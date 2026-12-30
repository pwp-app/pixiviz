import { waitUntil } from 'cloudflare:workers';
import { cacheSize, previews, type PreviewCache } from '../core/image/cache';
import '../core/safety/worker';
import { imageProxy } from '../core/image/handler';
import type { ReadOptions } from '../core/http';

let cache: PreviewCache | undefined;
export default {
  fetch(request: Request, env: ReadOptions & { IMAGE_CACHE_MAX_BYTES?: string }) {
    cache ??= previews(waitUntil, { maxSize: cacheSize(env.IMAGE_CACHE_MAX_BYTES, true) });
    return imageProxy(request, {
      ALLOWED_ORIGINS: env.ALLOWED_ORIGINS,
      NODE_AUTH_SECRET: env.NODE_AUTH_SECRET,
      PROBE_KEY: env.PROBE_KEY,
      client: request.headers.get('cf-connecting-ip') || '',
      previews: cache,
    });
  },
};
