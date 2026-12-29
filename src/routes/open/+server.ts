import { redirect } from '@sveltejs/kit';
import { target } from '#lib/links.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url }) => {
  const text = url.searchParams.get('url') || url.searchParams.get('text') || '';
  const matched = text.match(/https?:\/\/(?:www\.)?pixiv\.net\/[^\s]+/i);
  const path = target(matched?.[0] || text);
  // A shared URL may contain private query parameters. Only hand off Pixiv
  // artwork/artist links or IDs, never turn arbitrary shares into a search.
  redirect(303, /^\/(?:pic|artist)\/[0-9]+$/.test(path) ? path : '/');
};
