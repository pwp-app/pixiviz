import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

function signature(key: string, stamp: string, body: string) {
  return createHmac('sha256', key)
    .update('pixiviz-review-v1\n' + stamp + '\n' + body)
    .digest();
}

export function signedReview(key: string, body: string) {
  const stamp = Date.now() + '.' + randomUUID();
  return stamp + '.' + signature(key, stamp, body).toString('hex');
}

export function verifyReview(key: string, token: string, body: string) {
  const parts = /^(\d{13})\.([0-9a-f-]{36})\.([a-f0-9]{64})$/.exec(token);
  if (!key || !parts || Math.abs(Date.now() - Number(parts[1])) > 30_000) return false;
  return timingSafeEqual(signature(key, parts[1] + '.' + parts[2], body), Buffer.from(parts[3], 'hex'));
}

export async function pooledDecisions(url: string, key: string, body: string, request: typeof fetch) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.href !== endpoint.origin + '/')
    throw new Error('Invalid pool URL');
  return request(endpoint.origin + '/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Pixiviz-Signature': signedReview(key, body) },
    body,
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(8500),
  });
}
