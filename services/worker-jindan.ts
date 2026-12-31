import type { R2Bucket, R2ObjectBody } from '@cloudflare/workers-types';
import { discover, isRecord, origins, parseDirectory } from '#jindan';
import { hasScannerSignature, isScraperAgent } from '../core/scanner';
import { decodeSettings } from '#lib/directory.ts';

type Env = { DIRECTORIES: R2Bucket; SITE_ORIGIN: string };
const key = 'directory.json';
const manifestKey = 'immutable.json';
const assetPrefix = '_app/immutable/';
const asset = /^\/_app\/immutable\/(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\.(?:js|css)$/;
const assetRetentionMs = 7 * 86_400_000;
const maxManifestBytes = 262144;
const headers = {
  'access-control-allow-origin': '*',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

async function activeImmutableSet(bucket: R2Bucket): Promise<Set<string> | undefined> {
  const object = await bucket.get(manifestKey);
  if (!object || object.size > maxManifestBytes) return;
  const data = await object.json<unknown>().catch(() => undefined);
  if (!isRecord(data) || !Array.isArray(data.files) || !data.files.length) return;
  const active = new Set<string>();
  for (const item of data.files) {
    if (typeof item !== 'string' || !asset.test('/' + item)) return;
    active.add(item);
  }
  return active;
}

// Keep every file belonging to the active release indefinitely, regardless of
// how long ago it was deployed; only delete superseded _app/immutable/ files
// once they have aged past the 7-day Service Worker upgrade grace window.
async function pruneAssets(env: Env, now: number) {
  const active = await activeImmutableSet(env.DIRECTORIES);
  if (!active?.size) return;
  const expired: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const listed = await env.DIRECTORIES.list({ prefix: assetPrefix, limit: 1000, cursor });
    for (const item of listed.objects) {
      if (active.has(item.key)) continue;
      if (now - item.uploaded.getTime() >= assetRetentionMs) expired.push(item.key);
    }
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
  for (let i = 0; i < expired.length; i += 1000) {
    await env.DIRECTORIES.delete(expired.slice(i, i + 1000));
  }
}

async function read(object: R2ObjectBody | null) {
  if (!object || object.size > 65536) return;
  const envelope = await object.json<unknown>();
  if (isRecord(envelope) && envelope.code === 0 && isRecord(envelope.data)) return envelope.data;
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (isScraperAgent(request.headers.get('user-agent')) || hasScannerSignature(request, url)) {
      return new Response(null, { status: 403, headers });
    }
    if (request.method !== 'GET') {
      return new Response(null, { status: 405, headers: { ...headers, allow: 'GET' } });
    }
    if (pathname === '/jdc') {
      try {
        const data = parseDirectory(await read(await env.DIRECTORIES.get(key)), 'pixiviz', decodeSettings);
        if (data.revision > 0) {
          return Response.json(
            { code: 0, data },
            {
              headers: { ...headers, 'cache-control': 'public, max-age=0, s-maxage=30, must-revalidate' },
            },
          );
        }
      } catch {
        // Expired, unreadable or malformed snapshots must not become a new directory.
      }
      return Response.json({ code: 1 }, { status: 503, headers });
    }
    if (asset.test(pathname)) {
      const object = await env.DIRECTORIES.get(pathname.slice(1));
      if (object) {
        return new Response(object.body as unknown as ReadableStream, {
          headers: {
            ...headers,
            'content-type': pathname.endsWith('.js') ? 'application/javascript' : 'text/css',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        });
      }
    }
    return new Response(null, { status: 404, headers });
  },

  async scheduled(event: unknown, env: Env) {
    const snapshot = await env.DIRECTORIES.get(key);
    const previous = await read(snapshot)
      .then((raw) => (raw ? parseDirectory(raw, 'pixiviz', decodeSettings) : undefined))
      .catch(() => undefined);
    const { directory } = await discover({
      origin: origins([env.SITE_ORIGIN])[0],
      endpoints: ['/jdc'],
      app: 'pixiviz',
      decode: decodeSettings,
      timeout: 10000,
    });
    // Keep the last published revision even if the site falls back to defaults
    // during a database outage. Never extend a snapshot's expiry ourselves.
    if (
      !directory.revision ||
      (typeof previous?.revision === 'number' && directory.revision < previous.revision)
    ) {
      throw new Error('Refusing obsolete directory');
    }
    const unchanged =
      directory.revision === previous?.revision &&
      typeof previous.expiresAt === 'number' &&
      directory.expiresAt <= previous.expiresAt;
    if (!unchanged) {
      const body = JSON.stringify({ code: 0, data: directory });
      if (new TextEncoder().encode(body).length > 65536) throw new Error('Directory too large');
      await env.DIRECTORIES.put(key, body, {
        httpMetadata: { contentType: 'application/json' },
        onlyIf: snapshot ? { etagMatches: snapshot.etag } : { etagDoesNotMatch: '*' },
      });
    }
    const scheduledAt =
      isRecord(event) && typeof event.scheduledTime === 'number' && Number.isFinite(event.scheduledTime)
        ? Math.max(Date.now(), event.scheduledTime)
        : Date.now();
    await pruneAssets(env, scheduledAt).catch((error) => {
      console.warn('JinDan immutable asset prune failed', error);
    });
  },
};
