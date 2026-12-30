import sharp from 'sharp';
import type { Convert } from '../core/image/format';

// The preview LRU owns the byte budget. Do not maintain a second libvips
// operation cache or queue a gallery's worth of expensive AVIF encodes.
sharp.cache(false);
sharp.concurrency(1);
let active = 0;

export const convert: Convert = async (input, format) => {
  if (active >= 2) return;
  active++;
  try {
    const image = sharp(input, { limitInputPixels: 4 * 1024 * 1024 })
      .autoOrient()
      .timeout({ seconds: 3 });
    const output = await (
      format === 'avif' ? image.avif({ quality: 55, effort: 2 }) : image.webp({ quality: 82, effort: 3 })
    ).toBuffer();
    return new Uint8Array(output);
  } finally {
    active--;
  }
};
