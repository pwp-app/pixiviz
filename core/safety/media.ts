import { artworkId } from '../images';
import { isObject, record, type Payload } from '../contracts';
import { checkEnumeration } from '../guard';
import { Failure, fetchRead, limitedText, statusFailure, type ReadOptions } from '../http';
import { hasRating, restricted, risky } from './metadata';

// Only a short-lived public verdict. No request objects, tokens, image bytes
// or user identifiers are retained in the isolate.
const verdicts = new Map<number, { allowed: boolean; expires: number }>();
const ttl = 300000;

export function remember(id: number, allowed: boolean, verifiedAt = Date.now()) {
  if (verifiedAt + ttl <= Date.now()) return;
  const previous = verdicts.get(id);
  if (previous && previous.expires > Date.now() && !previous.allowed && allowed) return;
  if (verdicts.size >= 4096) verdicts.delete(verdicts.keys().next().value!);
  verdicts.set(id, { allowed, expires: verifiedAt + ttl });
}

export function rememberResponse(data: Payload, verifiedAt = Date.now()) {
  if (Array.isArray(data)) return;
  if ('illust' in data) remember(data.illust.id, true, verifiedAt);
  else if ('illusts' in data) data.illusts.forEach((item) => remember(item.id, true, verifiedAt));
  else if ('user_previews' in data)
    data.user_previews.forEach(({ illusts }) => {
      illusts.forEach((item) => remember(item.id, true, verifiedAt));
    });
}

export async function verifyMedia(path: string, env: ReadOptions, signal: AbortSignal, trusted = false) {
  // Profile and background paths have a different ID namespace. Never treat
  // the numeric prefix of a profile image as an illustration verdict.
  if (/^\/(?:c\/[^/]+\/)?(?:user-profile|background)\/img\//.test(path)) return;
  const id = artworkId(path);
  if (!id) throw new Failure(400, 'invalid_image');
  const cached = verdicts.get(id);
  if (cached && !cached.allowed && cached.expires > Date.now()) throw new Failure(403, 'filtered');
  const warmAllowed = !!cached?.allowed && cached.expires > Date.now();
  if (!warmAllowed && !trusted && env.client) {
    checkEnumeration('image-verdict', env.client, id, 45);
  }
  if (env.mediaVerdict) {
    // Only an explicit miss may use the public check. An authorization
    // error or a path mismatch must not fall through to an ID-only verdict.
    const current = await env.mediaVerdict(id, path);
    if (current === false) {
      remember(id, false);
      throw new Failure(403, 'filtered');
    }
    if (current === 'local-only') return current;
    if (current === true) return;
  }
  if (warmAllowed) return;
  // A separately deployed proxy has no API database or credentials. Check
  // the public rating at a fixed host before fetching any artwork bytes.
  const response = await fetchRead(env, 'https://www.pixiv.net/ajax/illust/' + id + '?lang=zh', {
    headers: { Referer: 'https://www.pixiv.net/', Accept: 'application/json' },
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.any([signal, AbortSignal.timeout(11500)]),
  });
  if (!response.ok) {
    void response.body?.cancel();
    throw statusFailure(response);
  }
  const result = record(JSON.parse(await limitedText(response, 3 * 1024 * 1024)));
  const data = result.body;
  if (
    result.error ||
    restricted(result) ||
    !isObject(data) ||
    Number(data.id) !== id ||
    !hasRating(data) ||
    risky(data)
  ) {
    remember(id, false);
    await env.onDeny?.(id);
    throw new Failure(403, 'filtered');
  }
  remember(id, true);
}
