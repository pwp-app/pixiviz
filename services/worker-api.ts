import '../core/safety/worker';
import { api, type ApiEnv } from '../core/pixiv/api';

export default {
  fetch: (request: Request, env: ApiEnv) => api(request, env, request.headers.get('cf-connecting-ip') || ''),
};
