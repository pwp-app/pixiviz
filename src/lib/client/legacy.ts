import { limitedText } from '#core/http.ts';
import { parseLibrary, type Library } from '#lib/library.ts';
import { hex } from './crypto';

const decoder = new TextDecoder();
const encoder = new TextEncoder();
export function oldJSON(value: unknown) {
  if (value instanceof ArrayBuffer || value instanceof Uint8Array) value = decoder.decode(value);
  for (let depth = 0; depth < 2 && typeof value === 'string'; depth++) value = JSON.parse(value);
  return value;
}

// level-js used both binary and string keys, and Pixiviz serialized the value
// twice. Abort creation on fresh profiles. Only an explicit erase request
// may touch the two legacy record keys. Leave unrelated object stores alone.
async function localLegacy(erase: boolean): Promise<Library | undefined> {
  const name = 'level-js-pixiviz-data';
  if (indexedDB.databases && !(await indexedDB.databases()).some((db) => db.name === name)) return;
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    let missing = false;
    open.onupgradeneeded = () => {
      missing = true;
      open.transaction?.abort();
    };
    open.onerror = () => (missing ? resolve(undefined) : reject(open.error));
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (!db.objectStoreNames.contains('pixiviz-data')) return resolve(undefined);
        const tx = db.transaction('pixiviz-data', erase ? 'readwrite' : 'readonly');
        const store = tx.objectStore('pixiviz-data');
        if (erase) {
          for (const key of ['user-history', 'user-collection']) {
            store.delete(encoder.encode(key));
            store.delete(key);
          }
          tx.oncomplete = () => resolve(undefined);
          tx.onabort = () => reject(tx.error);
          return;
        }
        const read = (key: string) => {
          const bytes = store.get(encoder.encode(key));
          const str = store.get(key);
          return () => oldJSON(bytes.result ?? str.result);
        };
        const history = read('user-history');
        const collection = read('user-collection');
        tx.oncomplete = () => {
          try {
            resolve(parseLibrary({ history: history() ?? [], collection: collection() ?? {} }));
          } catch (error) {
            reject(error);
          }
        };
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export const readLocalLegacy = () => localLegacy(false);
export async function eraseLocalLegacy() {
  await localLegacy(true);
  localStorage.removeItem(loginKey);
}

// Pixland 0.1.3 compatibility, only for an explicit one-time user import.
// No new data is encrypted with the legacy format or uploaded to Pixland.
async function enhance(password: string) {
  if (!password || !crypto.subtle) throw new Error('import_failed');
  let key = password;
  for (let i = 0; i < 16; i++) key = hex(await crypto.subtle.digest('SHA-256', encoder.encode(key)));
  return key;
}

async function decodeWithKey(text: string, enhanced: string) {
  const { AES, Utf8 } = await import('crypto-es');
  try {
    return parseLibrary(oldJSON(AES.decrypt(text.trim(), enhanced).toString(Utf8)));
  } catch {
    throw new Error('import_failed');
  }
}

const loginKey = 'pixland-storage';

// This hint only checks whether a key exists. Don't parse legacy credentials
// or contact the old host as a side effect of opening a page or signing in.
export function hasPixlandLogin() {
  try {
    return loginKey in localStorage;
  } catch {
    return false;
  }
}

async function pixlandKey(username: string, enhanced: string) {
  async function sign(value: string, hash: string) {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode('pixland'),
      { name: 'HMAC', hash },
      false,
      ['sign'],
    );
    return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
  }
  const first = await sign(username + '_' + enhanced, 'SHA-256');
  return sign(first, 'SHA-1');
}

async function readRemote(key: string, enhanced: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await fetch('https://worker.pixland.pwp.app/userData/' + key, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    // Pixland validates the referring site. Send only the current origin,
    // even when importing from a page containing a search term or work ID.
    referrerPolicy: 'strict-origin',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (response.status === 404) throw new Error('legacy_not_found');
  if (!response.ok) throw new Error('legacy_unavailable');
  const text = await limitedText(response, 24_000_000);
  signal.throwIfAborted();
  return decodeWithKey(text, enhanced);
}

export async function importPixland(username: string, password: string, signal: AbortSignal) {
  if (!username.trim() || !password.trim()) throw new Error('legacy_required');
  const enhanced = await enhance(password.trim());
  const key = await pixlandKey(username.trim(), enhanced);
  return readRemote(key, enhanced, signal);
}

// Only invoked after choosing Pixland as the migration source. The original
// login is left untouched and no credential is copied into the new profile.
export async function importSavedPixland(signal: AbortSignal) {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(loginKey) || 'null');
  } catch {
    throw new Error('legacy_invalid_session');
  }
  if (
    !saved ||
    typeof saved.username !== 'string' ||
    !saved.username.trim() ||
    typeof saved.password !== 'string' ||
    !/^[a-f0-9]{64}$/.test(saved.password) ||
    typeof saved.userKey !== 'string' ||
    !/^[a-f0-9]{40}$/.test(saved.userKey)
  )
    throw new Error('legacy_invalid_session');
  const key = await pixlandKey(saved.username, saved.password);
  if (key !== saved.userKey) throw new Error('legacy_invalid_session');
  const data = await readRemote(key, saved.password, signal);
  return { username: saved.username as string, data };
}
