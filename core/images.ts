// The browser only passes a path. All network targets are constructed on the
// server, with no user-controlled host, credentials, redirect or query string.
const allowed =
  /^\/(?:c\/[0-9a-zA-Z_-]{1,64}\/)?(?:img-master|img-original|img-zip-ugoira|custom-thumb|user-profile|background|img-inf)\/img\/(?:[0-9]{2,4}\/){6}[a-zA-Z0-9_-]{1,200}\.(?:jpeg|jpg|png|webp|gif|avif|zip)$/i;
export function validPath(path: string) {
  if (!allowed.test(path)) return false;
  const archive = path.startsWith('/img-zip-ugoira/');
  return archive === path.toLowerCase().endsWith('.zip');
}

export function isDownloadPath(path: string) {
  return /\/(?:img-original|img-zip-ugoira)\//i.test(path);
}

export function imagePath(value: unknown) {
  if (typeof value !== 'string' || value.length > 500) return '';
  const host = 'https://i.pximg.net';
  if (!value.startsWith(host + '/')) return '';
  const path = value.slice(host.length).split('?')[0];
  return validPath(path) ? path : '';
}

export function imageUrl(value: unknown) {
  const path = imagePath(value);
  return path ? 'https://i.pximg.net' + path : '';
}

export function artworkId(path: string) {
  const match = path.match(/\/([1-9]\d{0,14})_(?:p\d+|ugoira\d+(?:x\d+)?)(?:_[a-zA-Z0-9-]+)*\.[a-z0-9]+$/i);
  return match ? Number(match[1]) : 0;
}

export function illustrationUrl(value: unknown, id: number) {
  const path = imagePath(value);
  return path && artworkId(path) === id && !path.endsWith('.zip') ? 'https://i.pximg.net' + path : '';
}

export function portraitUrl(value: unknown) {
  const path = imagePath(value);
  return /^\/(?:c\/[^/]+\/)?(?:user-profile|background)\/img\//.test(path)
    ? 'https://i.pximg.net' + path
    : '';
}

export function proxyPaths(url: string, origins: string[] = []) {
  const path = imagePath(url);
  return path ? [...new Set([...origins, ''])].map((origin) => origin + '/image' + path) : [];
}

// A BlurHash starts with the packed component counts (1..9 per axis).
// Keep malformed node or backup data out of both the decoder and the API cache.
const base83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
export function validBlurHash(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 6 || value.length > 166) return false;
  const size = base83.indexOf(value[0]);
  if (size < 0 || size > 80 || value.length !== 4 + 2 * ((size % 9) + 1) * (Math.floor(size / 9) + 1))
    return false;
  for (const char of value) if (!base83.includes(char)) return false;
  return true;
}
