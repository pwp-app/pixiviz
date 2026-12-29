import { getDomain } from 'tldts';
import type { Site } from '#lib/directory.ts';

export function originsForMigration(directory: Site, origin: string) {
  const target = directory.sites[0];
  const domain = target && getDomain(target, { allowPrivateDomains: true });
  const previous = directory.settings.migrateFrom.filter(
    (url) => domain && url !== target && getDomain(url, { allowPrivateDomains: true }) === domain,
  );
  return { target, previous, from: origin === target && previous.length > 0, to: previous.includes(origin) };
}
