import { waitUntil } from 'cloudflare:workers';
import { edgeCache } from '#core/edge.ts';
import { checkRate } from '#core/guard.ts';
import { Failure, problem } from '#core/http.ts';
import type { RequestHandler } from './$types';
import { bindings } from '#lib/server/bindings.ts';
import { publicAnnouncements } from '#lib/server/announcements.ts';

export const GET: RequestHandler = ({ request, url, getClientAddress }) => {
  try {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) throw new Failure(403, 'origin_denied');
    const site = request.headers.get('sec-fetch-site')?.toLowerCase();
    if (site && site !== 'same-origin') throw new Failure(403, 'origin_denied');
    let client = '';
    try {
      client = getClientAddress();
    } catch {
      /* internal or local adapter call */
    }
    checkRate('announcements', client, 60);
  } catch (error) {
    return problem(error);
  }
  return publicAnnouncements(bindings.DB, request, edgeCache(url.origin, waitUntil));
};
