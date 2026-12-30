import { waitUntil } from 'cloudflare:workers';
import { edgeCache } from '#core/edge.ts';
import type { RequestHandler } from './$types';
import { bindings } from '#lib/server/bindings.ts';
import { publicAnnouncements } from '#lib/server/announcements.ts';

export const GET: RequestHandler = ({ request, url }) =>
  publicAnnouncements(bindings.DB, request, edgeCache(url.origin, waitUntil));
