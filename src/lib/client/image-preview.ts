import { decode, encode } from 'blurhash';
import { imagePath, isDownloadPath, validBlurHash } from '#core/images.ts';
import { policyHash } from '#core/safety/version.ts';

// Proxy, crop and format can differ between list, detail and original.
// Preserve the upload timestamp and page so a replacement never inherits old pixels.
export function previewKey(src: string) {
  const path = imagePath(src);
  return path.match(/\/img\/((?:\d+\/){6}\d+_(?:p\d+|ugoira\d+))(?:_[^/]+)?\.\w+$/)?.[1] ?? '';
}

type Preview = { image?: WeakRef<HTMLImageElement>; hash?: string; expires: number };
const previews = new Map<string, Preview>();
const decodedUrls = new Set<string>();
const listeners = new Map<string, Set<(image: HTMLImageElement) => void>>();
const limit = 256;
const decodedLimit = 512;
const storageKey = 'pixiviz-blurhash';
let restored = false;

export function isDecodedUrl(url: string): boolean {
  return !!url && decodedUrls.has(url);
}

export function rememberDecodedUrl(url: string): void {
  if (!url) return;
  decodedUrls.delete(url);
  decodedUrls.add(url);
  if (decodedUrls.size > decodedLimit) {
    const oldest = decodedUrls.values().next().value;
    if (oldest) decodedUrls.delete(oldest);
  }
}

function restore() {
  if (restored) return;
  restored = true;
  // Persist only tiny hashes in this tab, once on exit instead of on every load.
  window.addEventListener('pagehide', () => {
    try {
      const hashes = [];
      for (const [key, entry] of previews) {
        if (entry.hash && entry.expires > Date.now()) hashes.push([key, entry.hash, entry.expires]);
      }
      sessionStorage.setItem(storageKey, JSON.stringify({ policyHash, hashes }));
    } catch {
      // Private browsing can disable storage.
    }
  });
  try {
    const data = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (data?.policyHash !== policyHash || !Array.isArray(data.hashes)) return;
    for (const [key, hash, expires] of data.hashes.slice(-limit)) {
      if (typeof key === 'string' && Number.isFinite(expires) && expires > Date.now() && validBlurHash(hash))
        previews.set(key, { hash, expires });
    }
  } catch {
    // Missing or invalid placeholders never prevent the image from loading.
  }
}

export function forgetPreview(key: string) {
  previews.delete(key);
}

function sample(image: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 20;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(image, 0, 0, 20, 20);
  return encode(ctx.getImageData(0, 0, 20, 20).data, 20, 20, 4, 3);
}

export function rememberPreview(key: string, image: HTMLImageElement, hash?: string) {
  if (!key || isDownloadPath(image.src)) return;
  restore();
  const previous = previews.get(key);
  const existing = previous?.image?.deref();
  const entry: Preview = {
    expires: Date.now() + 5 * 60_000,
    hash: hash || previous?.hash,
    image: new WeakRef(existing && existing.naturalWidth > image.naturalWidth ? existing : image),
  };
  previews.delete(key);
  previews.set(key, entry);
  if (previews.size > limit) previews.delete(previews.keys().next().value!);
  for (const draw of listeners.get(key) ?? []) draw(image);
  if (entry.hash) return;
  const generate = () => {
    if (previews.get(key) !== entry || !image.isConnected) return;
    try {
      entry.hash = sample(image);
    } catch {
      // Canvas readback can be disabled. Decoded previews still work.
    }
  };
  if (window.requestIdleCallback) window.requestIdleCallback(generate, { timeout: 1500 });
  else setTimeout(generate, 0);
}

// Only build a backing canvas while there is something to show. Weak image
// references let an old feed and its event listeners be collected on navigation.
export function showPreview(img: HTMLImageElement, key: string, hash?: string, stageAspect?: number) {
  restore();
  const entry = previews.get(key);
  if (entry && entry.expires <= Date.now()) previews.delete(key);
  const cached = previews.get(key);
  const value = hash || cached?.hash;
  if (!stageAspect && !value) return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let width = 0;
  const draw = (source: HTMLImageElement) => {
    if (!source.complete || source.naturalWidth <= width) return;
    const scale = Math.min(1, 1200 / Math.max(source.naturalWidth, source.naturalHeight));
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    canvas.style.objectFit = 'contain';
    canvas.dataset.preview = 'image';
    width = source.naturalWidth;
    if (!canvas.isConnected) img.before(canvas);
  };
  if (stageAspect) {
    const source = cached?.image?.deref();
    if (source) draw(source);
    // A page thumbnail or detail image can finish while the original is in flight.
    const waiting = listeners.get(key) ?? new Set();
    waiting.add(draw);
    listeners.set(key, waiting);
  }
  if (!width && value) {
    const ratio = stageAspect || 1;
    canvas.width = Math.max(1, Math.round(24 * Math.min(1, ratio)));
    canvas.height = Math.max(1, Math.round(24 * Math.min(1, 1 / ratio)));
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    pixels.data.set(decode(value, canvas.width, canvas.height));
    ctx.putImageData(pixels, 0, 0);
    canvas.style.objectFit = stageAspect ? 'contain' : 'fill';
    canvas.dataset.preview = 'blurhash';
    img.before(canvas);
  }
  return (revealed = false) => {
    const waiting = listeners.get(key);
    if (waiting?.delete(draw) && !waiting.size) listeners.delete(key);
    if (!revealed || !canvas.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches)
      canvas.remove();
    else setTimeout(() => canvas.remove(), 300);
  };
}
