import { isDownloadPath, validPath } from '../../core/images';

export function isCacheableImagePath(pathname: string): boolean {
  return pathname.startsWith('/image/') && validPath(pathname.slice(6)) && !isDownloadPath(pathname);
}

// One Cache Storage entry per page and crop. Pixiv can put the codec in
// both the crop directory and the extension. Keep the upload revision on
// the response so a replacement invalidates the old pixels in the same slot.
export function imageCacheIdentity(url: URL, appOrigin: string) {
  if (
    (url.origin !== appOrigin && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    !isCacheableImagePath(url.pathname)
  )
    return;
  const path = url.pathname.slice('/image'.length, url.pathname.lastIndexOf('.'));
  const start = path.toLowerCase().lastIndexOf('/img/');
  const spec = path.slice(0, start);
  const parts = path.slice(start + 5).split('/');
  const filename = parts.pop()!;
  const crop = spec.replace(/^(\/c\/[^/]+)_(?:webp|avif|jpe?g|png|gif)(?=\/)/i, '$1');
  return {
    key: appOrigin + '/_pixiviz/thumbs' + crop + '/' + filename,
    revision: parts.map((part) => part.padStart(4, '0')).join(''),
  };
}

export function hasValidImageSignature(bytes: Uint8Array, mime: string): boolean {
  if (bytes.byteLength < 12) return false;
  switch (mime) {
    case 'image/jpeg':
    case 'image/jpg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/gif':
      return (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      );
    case 'image/webp':
      return (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
    case 'image/avif':
      return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
    default:
      return false;
  }
}

type PreviewResponse = Pick<Response, 'status' | 'redirected' | 'type' | 'headers'>;

export function previewInfo(response: PreviewResponse, maxBytes: number) {
  if (response.status !== 200 || response.redirected || response.type === 'opaque') return;
  if (
    response.headers.has('content-range') ||
    /no-store|private|no-cache/i.test(response.headers.get('cache-control') || '')
  )
    return;
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
  if (!/^image\/(?:jpeg|jpg|png|gif|webp|avif)$/.test(mime)) return;
  const length = Number(response.headers.get('content-length'));
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxBytes) return;
  return { mime, length };
}

export function canStoreImageBytes(response: PreviewResponse, bytes: Uint8Array, maxBytes: number) {
  const info = previewInfo(response, maxBytes);
  return !!info && bytes.byteLength === info.length && hasValidImageSignature(bytes, info.mime);
}
