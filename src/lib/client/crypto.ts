const utf8 = new TextEncoder();
export const MAX_LIBRARY_LENGTH = 1_790_000;

// Match encrypt()'s Base64 size with its IV and AES-GCM tag. Check before
// an import is queued so an oversized backup can't stall subsequent edits.
export function encryptedLength(data: unknown) {
  const bytes = utf8.encode(JSON.stringify(data)).length;
  return Math.ceil((bytes + 12 + 16) / 3) * 4;
}
export const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, '0')).join('');

export async function unsealKey(base64: string) {
  if (!globalThis.crypto?.subtle) throw new Error('insecure_context');
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  if (bytes.length !== 32) throw new Error('vault_unavailable');
  try {
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    bytes.fill(0);
  }
}

const aad = (owner: string, revision: number) => utf8.encode('pixiviz/v2/' + owner + '/' + revision);

export async function encrypt(key: CryptoKey, owner: string, revision: number, data: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(owner, revision) },
    key,
    utf8.encode(JSON.stringify(data)),
  );
  const bytes = new Uint8Array(12 + ciphertext.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(ciphertext), 12);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}

export async function decrypt(
  key: CryptoKey,
  owner: string,
  revision: number,
  value: string,
): Promise<unknown> {
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  const json = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(owner, revision) },
    key,
    bytes.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(json));
}
