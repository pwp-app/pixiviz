import type { RequestHandler } from './$types';
import { bindings } from '#lib/server/bindings.ts';
import { publicAnnouncements } from '#lib/server/announcements.ts';

export const GET: RequestHandler = ({ request }) => publicAnnouncements(bindings.DB, request);
