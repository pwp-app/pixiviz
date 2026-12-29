import { waitUntil } from 'cloudflare:workers';
import { previews } from '../core/image/cache';
import '../core/safety/worker';
import { imageProxy } from '../core/image/handler';
import type { ReadOptions } from '../core/http';

const cache = previews(waitUntil);
export default {
  fetch: (request: Request, env: ReadOptions) =>
    imageProxy(request, { ALLOWED_ORIGINS: env.ALLOWED_ORIGINS, previews: cache }),
};
