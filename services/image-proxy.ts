import { convert } from './convert';
import { cacheSize, previews } from '../core/image/cache';
import './filter.node';
import { imageProxy } from '../core/image/handler';
import { serve } from './http';
import { withdrawalCheck } from './withdrawals';

const checks = process.env.WITHDRAWAL_ORIGIN;
const env = {
  previews: previews(undefined, { maxSize: cacheSize(process.env.IMAGE_CACHE_MAX_BYTES) }),
  convert: process.env.IMAGE_TRANSFORM === 'off' ? undefined : convert,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  NODE_AUTH_SECRET: process.env.NODE_AUTH_SECRET,
  PROBE_KEY: process.env.PROBE_KEY,
  mediaVerdict: checks ? withdrawalCheck(checks) : undefined,
};
serve(async (request, client) => {
  const result = await imageProxy(request, { ...env, client });
  // A CDN that ignores Accept would serve AVIF to incompatible clients.
  // Enable shared caching for negotiated variants once the zone varies on Accept.
  if (process.env.IMAGE_CDN_VARY !== '1' && result.headers.get('vary')?.includes('Accept'))
    result.headers.set('cloudflare-cdn-cache-control', 'no-store');
  return result;
});
