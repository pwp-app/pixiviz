export type Format = 'avif' | 'webp';
export type Bytes = Uint8Array<ArrayBuffer>;
export type Convert = (input: Bytes, format: Format) => Promise<Bytes | undefined>;

// A wildcard alone is not evidence of decoder support. Use only three cache
// variants, independent of the number or ordering of browser Accept tokens.
export function preferredFormat(accept: string | null): Format | undefined {
  if (!accept || accept.length > 2048) return;
  const scores = { avif: 0, webp: 0 };
  for (const part of accept.toLowerCase().split(',')) {
    const [mime, ...params] = part.split(';').map((v) => v.trim());
    if (mime !== 'image/avif' && mime !== 'image/webp') continue;
    const weight = params.find((p) => /^q\s*=/.test(p));
    const value = weight ? Number(weight.slice(weight.indexOf('=') + 1).trim()) : 1;
    if (value > 0 && value <= 1) scores[mime === 'image/avif' ? 'avif' : 'webp'] = value;
  }
  if (scores.avif && scores.avif >= scores.webp) return 'avif';
  if (scores.webp) return 'webp';
}

export function canConvert(input: Bytes, mime: string) {
  if (mime === 'image/jpeg' || mime === 'image/jpg')
    return input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff;
  if (mime !== 'image/png' || input.byteLength < 33) return false;
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return false;
  // APNG declares acTL before IDAT. Never flatten animations to a still.
  for (let i = 8; i + 12 <= input.length; i += view.getUint32(i) + 12) {
    const type = view.getUint32(i + 4);
    if (type === 0x6163544c) return false;
    if (type === 0x49444154) return true;
  }
  return false;
}

export async function readBytes(body: ReadableStream<Uint8Array>, maxSize: number) {
  const bytes = new Uint8Array(maxSize);
  const reader = body.getReader();
  let used = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, used);
      if (value.byteLength > maxSize - used) throw new Error('Invalid image length');
      bytes.set(value, used);
      used += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
