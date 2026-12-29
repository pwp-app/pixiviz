import { createServer } from 'node:http';
import { Failure } from '../core/http';

// Private Compose network only. No file, credential, metadata or query is
// shared with the image container. A miss still requires the Pixiv rating.
export function withdrawalServer(restricted: (id: number) => boolean) {
  return createServer({ requestTimeout: 3000, headersTimeout: 3000 }, (req, res) => {
    res.setHeader('cache-control', 'no-store');
    const match = /^\/withdrawn\/([1-9]\d{0,14})$/.exec(req.url || '');
    if (req.method !== 'GET' || !match) {
      res.writeHead(404).end();
      return;
    }
    try {
      res.writeHead(restricted(Number(match[1])) ? 403 : 204).end();
    } catch {
      res.writeHead(503).end();
    }
  });
}

export function withdrawalCheck(origin: string, send: typeof fetch = fetch) {
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol))
    throw new Error('Invalid private withdrawal service');
  return async (id: number): Promise<false | undefined> => {
    try {
      const response = await send(url.origin + '/withdrawn/' + id, {
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(1500),
      });
      void response.body?.cancel();
      if (response.status === 403) return false;
      if (response.status === 204) return undefined;
    } catch {
      // A broken internal connection cannot authorize serving cached media.
    }
    throw new Failure(503, 'moderation_unavailable');
  };
}
