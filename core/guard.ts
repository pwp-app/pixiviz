import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Failure, problem, type GuardOptions, type ReadOptions } from './http';
import {
  hasScannerSignature,
  isAttackScannerAgent,
  isScannerPath,
  isScraperAgent,
  scannerHeaderNames,
} from './scanner';
export {
  hasScannerSignature,
  isAttackScannerAgent,
  isScannerPath,
  isScraperAgent,
  scannerHeaderNames,
  type GuardOptions,
};

export type SourceKind = 'api' | 'image-preview' | 'image-download' | 'same-origin' | 'health';

const internalHeader = 'x-pixiviz-internal';
const nodeAuthHeader = 'x-pixiviz-node-auth';
const probeHeader = 'x-pixiviz-probe';
let internalSecret = '';
// Workers disallow CSPRNG calls during top-level module evaluation.
const secret = () => (internalSecret ||= randomBytes(16).toString('hex'));

export function markInternalRequest(headers: Headers) {
  headers.set(internalHeader, secret());
}

export function hasInternalHeader(headers: Headers) {
  return headers.has(internalHeader);
}

export function isInternalRequest(request: Request) {
  return !!internalSecret && request.headers.get(internalHeader) === internalSecret;
}

function nodeDigest(secret: string, stamp: string, origin: string, pathAndQuery: string) {
  return createHmac('sha256', secret)
    .update('pixiviz-node-v1\n' + stamp + '\n' + origin + '\n' + pathAndQuery)
    .digest();
}

export function signNodeHeaders(headers: Headers, siteOrigin: string, target?: URL, secret?: string) {
  if (!secret || !target) return;
  const stamp = String(Date.now());
  const mac = nodeDigest(secret, stamp, siteOrigin, target.pathname + target.search).toString('hex');
  headers.set(nodeAuthHeader, stamp + '.' + mac);
}

export function verifyNodeRequest(request: Request, url: URL, secret?: string): 'valid' | 'invalid' | 'none' {
  const token = request.headers.get(nodeAuthHeader);
  if (token === null) return 'none';
  if (!secret) return 'invalid';
  const parts = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!parts || Math.abs(Date.now() - Number(parts[1])) > 30_000) return 'invalid';
  const origin = request.headers.get('origin') || '';
  const expected = nodeDigest(secret, parts[1], origin, url.pathname + url.search);
  return timingSafeEqual(expected, Buffer.from(parts[2], 'hex')) ? 'valid' : 'invalid';
}

export function verifyProbeRequest(request: Request, probeKey?: string): 'valid' | 'invalid' | 'none' {
  const token = request.headers.get(probeHeader);
  if (token === null) return 'none';
  if (!probeKey || !token || token.length > 512) return 'invalid';
  const left = createHash('sha256').update(token).digest();
  const right = createHash('sha256').update(probeKey).digest();
  return timingSafeEqual(left, right) ? 'valid' : 'invalid';
}

function expandIpv6Prefix(raw: string): string | undefined {
  const zone = raw.indexOf('%');
  const clean = (zone === -1 ? raw : raw.slice(0, zone)).toLowerCase();
  if (!/^[0-9a-f:]+$/.test(clean)) return;
  const halves = clean.split('::');
  if (halves.length > 2) return;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return;
  const groups = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((g) => !g || g.length > 4)) return;
  if (groups.slice(0, 7).every((g) => Number.parseInt(g, 16) === 0) && Number.parseInt(groups[7], 16) === 1) {
    return '';
  }
  return (
    'v6:' +
    groups
      .slice(0, 4)
      .map((g) => g.padStart(4, '0'))
      .join(':')
  );
}

// Collapse IPv6 clients to their /64 prefix so rotating addresses within one
// allocation shares the same scraping budget. Ignore loopback test traffic.
export function clientBucket(address: string): string {
  let ip = address.trim().toLowerCase();
  if (!ip || ip === 'local' || ip === 'localhost') return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    const octets = ip.split('.').map(Number);
    if (octets.some((n) => n > 255)) return '';
    if (octets[0] === 127) return '';
    return 'v4:' + octets.join('.');
  }
  return expandIpv6Prefix(ip) ?? '';
}

type WindowState = {
  count: number;
  resetAt: number;
  blockedUntil: number;
  strikes: number;
  seen?: Set<number>;
};

const maxBuckets = 4096;
const buckets = new Map<string, WindowState>();

export function resetGuards() {
  buckets.clear();
}

function acquireWindow(
  scope: string,
  client: string,
  windowMs: number,
  now: number,
): WindowState | undefined {
  const key = clientBucket(client);
  if (!key) return;
  const slot = scope + '\0' + key;
  let state = buckets.get(slot);
  if (state) {
    if (now < state.blockedUntil) {
      throw new Failure(429, 'rate_limited', Math.max(1, Math.ceil((state.blockedUntil - now) / 1000)));
    }
    if (now >= state.resetAt) {
      if (now - state.resetAt >= windowMs) state.strikes = Math.max(0, state.strikes - 1);
      state.count = 0;
      state.seen?.clear();
      state.resetAt = now + windowMs;
    }
    buckets.delete(slot);
    buckets.set(slot, state);
    return state;
  }
  while (buckets.size >= maxBuckets) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
  state = { count: 0, resetAt: now + windowMs, blockedUntil: 0, strikes: 0 };
  buckets.set(slot, state);
  return state;
}

function trip(state: WindowState, now: number): never {
  state.strikes = Math.min(state.strikes + 1, 5);
  const penaltyMs = Math.min(300_000, 60_000 * 2 ** (state.strikes - 1));
  state.blockedUntil = now + penaltyMs;
  throw new Failure(429, 'rate_limited', Math.ceil(penaltyMs / 1000));
}

export function checkRate(scope: string, client: string, limit: number, windowMs = 60_000, now = Date.now()) {
  const state = acquireWindow(scope, client, windowMs, now);
  if (!state) return;
  state.count++;
  if (state.count > limit) trip(state, now);
}

export function checkEnumeration(
  scope: string,
  client: string,
  id: number,
  limit: number,
  windowMs = 60_000,
  now = Date.now(),
) {
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const state = acquireWindow(scope, client, windowMs, now);
  if (!state) return;
  const seen = (state.seen ??= new Set<number>());
  if (seen.has(id)) return;
  if (seen.size >= limit) trip(state, now);
  seen.add(id);
}

export function penalizeClient(client: string, durationMs = 300_000, now = Date.now()) {
  const state = acquireWindow('scanner-ban', client, durationMs, now);
  if (!state) return;
  state.strikes = Math.min(state.strikes + 1, 5);
  state.blockedUntil = Math.max(state.blockedUntil, now + durationMs);
}

export function checkClientPenalty(client: string, now = Date.now()) {
  const key = clientBucket(client);
  if (!key) return;
  const state = buckets.get('scanner-ban\0' + key);
  if (state && now < state.blockedUntil) {
    throw new Failure(403, 'origin_denied');
  }
}

// Upfront pre-filter executed at the ingress boundary before routing, SSR,
// CORS preflights, health responses, cache lookups or database queries.
export function rejectAutomatedRequest(request: Request, url: URL, client = '', now = Date.now()) {
  checkClientPenalty(client, now);
  const ua = request.headers.get('user-agent');
  if (hasScannerSignature(request, url) || isAttackScannerAgent(ua)) {
    penalizeClient(client, 300_000, now);
    throw new Failure(403, 'origin_denied');
  }
  if (isScraperAgent(ua)) {
    penalizeClient(client, 60_000, now);
    throw new Failure(403, 'origin_denied');
  }
}

export function allowedOriginList(raw?: string) {
  return (raw || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function verifySource(
  request: Request,
  url: URL,
  env: GuardOptions,
  kind: SourceKind,
  client = '',
): { trusted: boolean } {
  if (isInternalRequest(request)) return { trusted: true };

  const probe = verifyProbeRequest(request, env.PROBE_KEY);
  if (probe === 'invalid') throw new Failure(403, 'origin_denied');
  if (probe === 'valid') return { trusted: true };

  const allowed = allowedOriginList(env.ALLOWED_ORIGINS);
  const wildcard = kind !== 'same-origin' && allowed.includes('*');
  const origin = request.headers.get('origin');
  const permits = (candidate: string) =>
    candidate === url.origin || (kind !== 'same-origin' && (wildcard || allowed.includes(candidate)));

  const node = verifyNodeRequest(request, url, env.NODE_AUTH_SECRET);
  if (node === 'invalid') throw new Failure(403, 'origin_denied');
  if (origin && !permits(origin)) throw new Failure(403, 'origin_denied');
  if (node === 'valid') return { trusted: true };

  rejectAutomatedRequest(request, url, client);

  if (kind === 'health') return { trusted: false };

  const referer = request.headers.get('referer');
  let refererOrigin = '';
  if (referer !== null) {
    const parsed = URL.parse(referer);
    if (!parsed) throw new Failure(403, 'origin_denied');
    refererOrigin = parsed.origin;
    if (!wildcard && !permits(refererOrigin)) throw new Failure(403, 'origin_denied');
  }

  const site = request.headers.get('sec-fetch-site')?.toLowerCase();
  const mode = request.headers.get('sec-fetch-mode')?.toLowerCase();
  const dest = request.headers.get('sec-fetch-dest')?.toLowerCase();

  if (site && !['same-origin', 'same-site', 'cross-site', 'none'].includes(site)) {
    throw new Failure(403, 'origin_denied');
  }
  if (site === 'same-origin' && origin && origin !== url.origin) {
    throw new Failure(403, 'origin_denied');
  }

  if (kind === 'same-origin') {
    if (site && site !== 'same-origin') throw new Failure(403, 'origin_denied');
    if (request.headers.get('x-pixiviz') !== '1' && site !== 'same-origin') {
      throw new Failure(403, 'origin_denied');
    }
    return { trusted: false };
  }

  if (kind === 'api') {
    if (site === 'none') throw new Failure(403, 'origin_denied');
    if (mode && mode !== 'cors' && mode !== 'same-origin') throw new Failure(403, 'origin_denied');
    if (dest && dest !== 'empty') throw new Failure(403, 'origin_denied');
  }

  if (!wildcard) {
    if (site === 'cross-site' || site === 'same-site') {
      if (!origin && !refererOrigin) throw new Failure(403, 'origin_denied');
    }
    if (!origin) {
      const sameOriginBrowser =
        site === 'same-origin' ||
        refererOrigin === url.origin ||
        allowed.includes(refererOrigin) ||
        (!site && request.headers.get('x-pixiviz') === '1');
      if (!sameOriginBrowser) throw new Failure(403, 'origin_denied');
    }
  }

  return { trusted: false };
}

export async function readOnly(
  request: Request,
  env: ReadOptions,
  handler: (url: URL, context: { trusted: boolean }) => Promise<Response>,
  resolveKind?: (url: URL) => SourceKind,
) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const allowed = allowedOriginList(env.ALLOWED_ORIGINS);
  if (origin && origin !== url.origin && !allowed.includes('*') && !allowed.includes(origin)) {
    return problem(new Failure(403, 'origin_denied'));
  }
  let response: Response;
  try {
    const trustedBypass =
      isInternalRequest(request) ||
      verifyProbeRequest(request, env.PROBE_KEY) === 'valid' ||
      verifyNodeRequest(request, url, env.NODE_AUTH_SECRET) === 'valid';
    if (!trustedBypass) {
      rejectAutomatedRequest(request, url, env.client || '');
    }
    if (request.method === 'OPTIONS') {
      response = new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'Range, If-None-Match, If-Modified-Since, X-Pixiviz',
          'access-control-max-age': '86400',
        },
      });
    } else if (request.method === 'GET' || request.method === 'HEAD') {
      const kind = resolveKind ? resolveKind(url) : 'api';
      const context = verifySource(request, url, env, kind, env.client || '');
      response = await handler(url, context);
    } else {
      response = problem(new Failure(405, 'method_not_allowed'));
      response.headers.set('allow', 'GET, HEAD, OPTIONS');
    }
  } catch (error) {
    response = problem(error);
  }
  if (allowed.includes('*')) response.headers.set('access-control-allow-origin', '*');
  else {
    response.headers.append('vary', 'Origin');
    if (origin) response.headers.set('access-control-allow-origin', origin);
  }
  response.headers.set(
    'access-control-expose-headers',
    'X-Pixiviz-Source, X-Pixiviz-Cache, X-Pixiviz-Edge, X-Pixiviz-Review, Retry-After, Content-Range, ETag',
  );
  response.headers.set('x-content-type-options', 'nosniff');
  if (request.method === 'HEAD') return new Response(null, response);
  return response;
}
