import { unzipSync } from 'fflate';
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import type { Animation } from '#core/contracts.ts';

type Task = {
  archive: Blob;
  frames: Animation['ugoira_metadata']['frames'];
  gif: boolean;
};
const tooLarge = () => new Error('unsupported_animation');
async function processFrames({ archive, frames, gif }: Task) {
  if (!frames.length || frames.length > 2000 || archive.size > 96 * 1024 * 1024) throw tooLarge();
  const wanted = new Set(frames.map((f) => f.file));
  let size = 0;
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()), {
    filter: (file) => {
      if (!wanted.has(file.name) || !/^[a-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i.test(file.name)) return false;
      size += file.originalSize;
      if (file.originalSize > 12 * 1024 * 1024 || size > 156 * 1024 * 1024) throw tooLarge();
      return true;
    },
  });
  const blobs = frames.map(({ file }) => {
    if (!files[file]) throw new Error('missing frame');
    return new Blob([files[file] as Uint8Array<ArrayBuffer>], {
      type: file.endsWith('png') ? 'image/png' : file.endsWith('webp') ? 'image/webp' : 'image/jpeg',
    });
  });
  if (!gif) return blobs;
  if (!globalThis.OffscreenCanvas || !globalThis.createImageBitmap) throw tooLarge();
  const encoder = GIFEncoder();
  let surface: OffscreenCanvas | undefined;
  for (const [i, blob] of blobs.entries()) {
    const bitmap = await createImageBitmap(blob);
    try {
      const { width, height } = bitmap;
      if (width * height > 8000000 || width * height * frames.length > 180000000) throw tooLarge();
      surface ??= new OffscreenCanvas(width, height);
      if (width !== surface.width || height !== surface.height) throw new Error('invalid frame');
      const ctx = surface.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw tooLarge();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0);
      const rgba = ctx.getImageData(0, 0, width, height).data;
      const palette = quantize(rgba, 256);
      encoder.writeFrame(applyPalette(rgba, palette), width, height, { palette, delay: frames[i].delay });
      if (encoder.bytesView().length > 100 * 1024 * 1024) throw tooLarge();
      self.postMessage({ progress: (i + 1) / frames.length });
    } finally {
      bitmap.close();
    }
  }
  encoder.finish();
  return new Blob([encoder.bytesView() as Uint8Array<ArrayBuffer>], { type: 'image/gif' });
}
self.onmessage = (event: MessageEvent<Task>) => {
  processFrames(event.data)
    .then((result) => self.postMessage({ result }))
    .catch((error) =>
      self.postMessage({
        error: error?.message === 'unsupported_animation' ? error.message : 'animation_failed',
      }),
    );
};
