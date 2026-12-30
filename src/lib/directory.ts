import { array, plain, record, safeLink } from '#core/contracts.ts';
import { origins, type Directory } from '#jindan';

export type Notice = { id: string; title: string; content: string; expires: number; footer: string };
export type Announcement = Notice & { published: boolean; updated: number; revision: number };
export type AnnouncementCommand = { op: 'list' } | { op: 'create' | 'update' | 'remove'; post: Announcement };
export type Settings = {
  maintenance: string;
  syncMaintenance: string;
  registration: boolean;
  search: boolean;
  antiShare: boolean;
  guide: string;
  donation: string;
  github: boolean;
  sponsor: boolean;
  announcements: Notice[];
  migrateFrom: string[];
};
export type Site = Directory<Settings> & { viaSite?: string };
export type Boot = { directory: Site; endpoints: string[]; mail: boolean; recovered?: 'network' | 'cache' };
export type PageBoot = { boot: Boot; siteOrigin: string; restricted: boolean };
export type ShellInfo = Pick<Boot, 'endpoints' | 'mail'> &
  Pick<Site, 'revision' | 'expiresAt'> & { recoveryEndpoint?: string };

export function restrictedBrowser(site: Site, agent: string) {
  return site.settings.antiShare && /MicroMessenger|\bQQ\//i.test(agent);
}

export function decodeSettings(input: unknown): Settings {
  const raw = record(input);
  const announcements = array(raw.announcements)
    .slice(0, 10)
    .map((value) => {
      const item = record(value);
      return {
        id: plain(String(item.id ?? ''), 80),
        title: plain(item.title, 100),
        content: plain(item.content, 1200),
        footer: plain(item.footer, 120),
        expires: Number(item.expires) || 0,
      };
    })
    .filter((notice) => notice.id && notice.title && notice.content && Number.isSafeInteger(notice.expires));
  return {
    maintenance: plain(raw.maintenance, 400),
    syncMaintenance: plain(raw.syncMaintenance, 250),
    registration: raw.registration !== false,
    search: raw.search !== false,
    antiShare: raw.antiShare === true,
    guide: safeLink(raw.guide),
    donation: safeLink(raw.donation),
    github: raw.github !== false,
    sponsor: raw.sponsor === true,
    announcements,
    migrateFrom: origins(raw.migrateFrom ?? []),
  };
}

// Projection is deliberate. Never serialize the operator's raw JSON, D1
// records, provider settings or environment into HTML or public endpoints.
export function publicDirectory(raw: unknown, revision: number, end?: number, now = Date.now()): Site {
  const config = record(raw);
  const services = record(config.services);
  return {
    app: 'pixiviz',
    schema: 2,
    revision,
    expiresAt: Math.min(end ?? Infinity, now + 86400000),
    sites: origins(config.sites ?? []),
    services: {
      api: origins(services.api ?? []),
      images: origins(services.images ?? []),
      downloads: origins(services.downloads ?? []),
      assets: origins(services.assets ?? []),
    },
    settings: decodeSettings(config.settings),
  };
}
