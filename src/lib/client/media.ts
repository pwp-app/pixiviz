import type { Library } from '#lib/library.ts';
import { proxyPaths } from '#core/images.ts';
import type { Artwork, Images } from '#core/contracts.ts';
import type { Templates } from './settings';
import { denied, healthChecks } from './nodes';

export function pages(item: Artwork): Images[] {
  if (item.meta_pages.length) return item.meta_pages.map((page) => page.image_urls);
  return [
    { ...item.image_urls, original: item.meta_single_page.original_image_url || item.image_urls.original },
  ];
}
export function filename(item: Artwork, prefs: Templates, index = 0, ext?: string) {
  const template = item.page_count > 1 && !ext ? prefs.multiFileName : prefs.singleFileName;
  const values = { id: String(item.id), author: item.user.name, title: item.title, index: String(index + 1) };
  const name = template
    .replace(/\{(id|author|title|index)\}/g, (_, key: keyof typeof values) => values[key])
    .replace(/[\\/<>:*?"|\x00-\x1f\x7f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 70);
  const suffix = ext || pages(item)[index]?.original?.split('.').pop() || 'jpg';
  return (name || String(item.id)) + '.' + suffix;
}

export function exportBackup({ version, history, folders, cleared }: Library) {
  const data = JSON.stringify({ version, history, folders, cleared });
  saveBlob(
    new Blob([data], { type: 'application/json' }),
    'pixiviz-' + new Date().toISOString().slice(0, 10) + '.json',
  );
}

export function saveBlob(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export type Progress = (fraction: number) => void;
export async function download(url: string, origins: string[], signal: AbortSignal, progress?: Progress) {
  if (!url) throw new Error('no_image');
  for (const path of proxyPaths(url, origins)) {
    signal.throwIfAborted();
    try {
      const response = await fetch(path, {
        cache: 'no-store',
        headers: { Accept: 'application/octet-stream' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok || !response.body) {
        if (await denied(response)) break;
        throw new Error('download_failed');
      }
      const type = response.headers.get('content-type')?.split(';')[0] ?? '';
      if (
        !/^(image\/(jpeg|png|gif|webp|avif)|application\/(zip|x-zip-compressed|octet-stream))$/i.test(type)
      ) {
        void response.body.cancel();
        throw new Error('download_failed');
      }
      const total = Number(response.headers.get('content-length'));
      const reader = response.body.getReader();
      const parts: BlobPart[] = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.length;
        if (loaded > 128 * 1024 * 1024) {
          await reader.cancel();
          throw new Error('too_large');
        }
        parts.push(value as Uint8Array<ArrayBuffer>);
        if (total > 0) progress?.(Math.min(1, loaded / total));
      }
      if (!loaded) throw new Error('download_failed');
      progress?.(1);
      return new Blob(parts, { type });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.message === 'too_large') throw error;
      if (path.startsWith('https://') && healthChecks && navigator.onLine)
        healthChecks.failed('downloads', new URL(path).origin);
    }
  }
  throw new Error('download_failed');
}

export async function asPNG(url: string, origins: string[], signal: AbortSignal) {
  const original = await download(url, origins, signal);
  if (original.type === 'image/png') return original;
  const bitmap = await createImageBitmap(original);
  try {
    if (bitmap.width * bitmap.height > 32_000_000) throw new Error('too_large');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no_clipboard'))), 'image/png');
    });
  } finally {
    bitmap.close();
  }
}

// A multi-page ZIP avoids repeated browser download prompts. Store already
// compressed images verbatim and limit peak memory on mobile.
export async function bundle(
  item: Artwork,
  prefs: Templates,
  origins: string[],
  signal: AbortSignal,
  progress: Progress,
) {
  const { zipSync } = await import('fflate');
  const files: Record<string, Uint8Array> = Object.create(null);
  const list = pages(item);
  let size = 0;
  for (const [index, page] of list.entries()) {
    const blob = await download(page.original || '', origins, signal, (fraction) =>
      progress((index + fraction) / list.length),
    );
    size += blob.size;
    if (size > 200 * 1024 * 1024) throw new Error('too_large');
    let name = filename(item, prefs, index);
    if (files[name]) name = index + 1 + '-' + name;
    files[name] = new Uint8Array(await blob.arrayBuffer());
  }
  signal.throwIfAborted();
  return new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}
