import { publishedDirectory } from '#lib/server/directory.ts';
import { originsForMigration } from '#lib/server/migration.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  const directory = await publishedDirectory(url);
  const { to, target } = originsForMigration(directory, url.origin);
  return Response.json(to ? { [target + '/']: { allow_migration: true } } : {}, {
    headers: { 'cache-control': 'no-cache' },
  });
};
