import { previewLimit, previewRequest, type PreviewCache } from './cache';
import { preferredFormat, type Convert } from './format';
import { checkRate, readOnly } from '../guard';
import { verifyMedia } from '../safety/media';
import { Failure, fetchRead, statusFailure, type ReadOptions } from '../http';
import { isDownloadPath, validPath } from '../images';
import { identifyNodeRequest } from '../node-headers';

const forwarded = ['etag', 'last-modified', 'accept-ranges', 'content-range', 'content-length'];
const limit = 128 * 1024 * 1024;

export function imageProxy(
  request: Request,
  env: ReadOptions & {
    previews?: PreviewCache;
    imageNode?: string;
    imagePolicy?: () => string;
    convert?: Convert;
  } = {},
) {
  return readOnly(
    request,
    env,
    async (url, { trusted }) => {
      if (url.pathname === '/image/health') {
        if (!trusted) checkRate('health', env.client || '', 120);
        return Response.json(
          { ok: true, service: 'image-proxy' },
          { headers: { 'cache-control': 'no-store' } },
        );
      }
      if (!url.pathname.startsWith('/image/')) throw new Failure(404, 'not_found');
      const path = url.pathname.slice('/image'.length);
      if (!validPath(path) || url.search) throw new Failure(400, 'invalid_image');
      if (!trusted) {
        checkRate(
          isDownloadPath(path) ? 'image-download' : 'image-preview',
          env.client || '',
          isDownloadPath(path) ? 30 : 360,
        );
      }
      const headers = new Headers({ 'Accept-Encoding': 'identity' });
      if (env.imageNode) {
        identifyNodeRequest(
          headers,
          url.origin,
          new URL('/image' + path, env.imageNode),
          env.NODE_AUTH_SECRET,
        );
      } else headers.set('Referer', 'https://www.pixiv.net/');
      const range = request.headers.get('range');
      if (range && !/^bytes=(?:\d{1,14}-\d{0,14}|-\d{1,14})$/.test(range)) {
        throw new Failure(416, 'invalid_range');
      }
      for (const key of ['if-none-match', 'if-modified-since', 'range', 'if-range']) {
        const value = request.headers.get(key);
        if (value && value.length <= 256) headers.set(key, value);
      }
      const verdict = await verifyMedia(path, env, request.signal, trusted);
      const preview = verdict !== 'local-only' && previewRequest(request, path);
      const varies =
        !isDownloadPath(path) && /\.(?:png|jpe?g)$/i.test(path) && !!env.convert && !env.imageNode;
      const format = preview && varies ? preferredFormat(request.headers.get('accept')) : undefined;
      // A Worker always requests source bytes, including from a pinned Docker
      // node. Only direct requests to the self-hosted service negotiate a codec.
      if (env.imageNode) {
        headers.set(
          'accept',
          request.headers.get('accept') === 'application/octet-stream' ? 'application/octet-stream' : '*/*',
        );
      }
      const key = preview
        ? env.previews?.key(request, path, format, env.imagePolicy?.() ?? env.imageNode)
        : undefined;
      const deliver = (response: Response) => {
        if (varies) response.headers.append('vary', 'Accept');
        return response;
      };
      if (key) {
        const cached = await env.previews!.read(key);
        if (cached) return deliver(cached);
      }
      const upstream = await fetchRead(
        env,
        (env.imageNode ? env.imageNode + '/image' : 'https://i.pximg.net') + path,
        {
          headers,
          method: request.method,
          redirect: 'manual',
          credentials: 'omit',
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(60000)]),
        },
        7500,
      );
      const { status } = upstream;
      if (![200, 206, 304, 416].includes(status)) {
        void upstream.body?.cancel();
        throw statusFailure(upstream);
      }
      const length = Number(upstream.headers.get('content-length'));
      const cacheable =
        preview &&
        status === 200 &&
        Number.isSafeInteger(length) &&
        length > 0 &&
        length <= previewLimit &&
        !upstream.headers.has('content-range') &&
        !/no-store|private|no-cache/i.test(upstream.headers.get('cache-control') || '') &&
        upstream.headers.get('x-pixiviz-review') !== 'local-only';
      const responseHeaders = new Headers({
        'content-security-policy': "default-src 'none'; sandbox",
        'cross-origin-resource-policy': 'cross-origin',
        'cache-control': cacheable
          ? 'public, max-age=300, s-maxage=300, no-transform'
          : 'no-store, no-transform',
      });
      for (const key of forwarded) {
        const value = upstream.headers.get(key);
        if (value) responseHeaders.set(key, value);
      }
      if (status === 304 || status === 416) {
        void upstream.body?.cancel();
        responseHeaders.delete('content-length');
        return deliver(new Response(null, { headers: responseHeaders, status }));
      }
      const mime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
      const zip = path.endsWith('.zip');
      const valid = zip
        ? ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'].includes(mime)
        : /^image\/(?:png|jpeg|jpg|webp|gif|avif)$/.test(mime);
      if (
        !valid ||
        (responseHeaders.has('content-length') &&
          (!Number.isSafeInteger(length) || length < 0 || length > limit))
      ) {
        void upstream.body?.cancel();
        throw new Failure(502, 'invalid_image_response');
      }
      if (zip) responseHeaders.set('content-disposition', 'attachment');
      responseHeaders.set('content-type', zip ? 'application/zip' : mime);
      let bytes = 0;
      const body =
        upstream.body && !responseHeaders.has('content-length')
          ? upstream.body.pipeThrough(
              new TransformStream({
                transform(chunk, controller) {
                  bytes += chunk.byteLength;
                  if (bytes > limit) throw new Error('Size limit exceeded');
                  controller.enqueue(chunk);
                },
              }),
            )
          : upstream.body;
      const result = new Response(body, { headers: responseHeaders, status });
      if (!key || !cacheable) return deliver(result);
      const convert =
        env.imageNode || /no-transform/i.test(upstream.headers.get('cache-control') || '')
          ? undefined
          : env.convert;
      return deliver(await env.previews!.write(key, result, format, convert));
    },
    (url) => {
      if (url.pathname === '/image/health') return 'health';
      const path = url.pathname.startsWith('/image/') ? url.pathname.slice('/image'.length) : '';
      return isDownloadPath(path) ? 'image-download' : 'image-preview';
    },
  );
}
