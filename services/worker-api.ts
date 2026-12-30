import { waitUntil } from 'cloudflare:workers';
import { edgeCache } from '../core/edge';
import '../core/safety/worker';
import { api, type ApiEnv } from '../core/pixiv/api';

export default {
  fetch: (request: Request, env: ApiEnv) =>
    api(
      request,
      { ...env, waitUntil, edge: edgeCache(new URL(request.url).origin, waitUntil) },
      request.headers.get('cf-connecting-ip') || '',
    ),
};
