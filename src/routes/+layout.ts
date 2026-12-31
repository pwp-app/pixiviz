import { browser } from '$app/env';
import { redirect } from '@sveltejs/kit';
import { parseDirectory } from '#jindan';
import { get, set } from '#lib/client/settings.ts';
import { decodeSettings, restrictedBrowser, type Boot, type PageBoot } from '#lib/directory.ts';
import type { LayoutLoad } from './$types';

function resume(content: string): PageBoot {
  const boot: Boot = JSON.parse(decodeURIComponent(content));
  // The worker cannot see JinDan v2's localStorage. Apply its revision
  // floor before any page load contacts a node, without a second /jdc race.
  const key = 'jindan:2:pixiviz:' + JSON.stringify([location.origin, boot.endpoints]);
  boot.recovered ??= 'network';
  try {
    const cached = get(key);
    if (cached) {
      const site = parseDirectory(JSON.parse(cached), 'pixiviz', decodeSettings);
      if (site.revision > boot.directory.revision || boot.directory.expiresAt <= Date.now()) {
        boot.directory = site;
        boot.recovered = 'cache';
      }
    }
  } catch {
    // Storage may be disabled, corrupt or expired.
  }
  if (boot.recovered === 'network') set(key, JSON.stringify(boot.directory));
  return {
    boot,
    siteOrigin: boot.directory.sites[0] || location.origin,
    restricted: restrictedBrowser(boot.directory, navigator.userAgent),
  };
}

// A server load would force a cold CSR navigation through /__data.json
// on the very origin that just failed. Kit inlines the normal fetch for
// hydration. The worker supplies the same public fields on recovery.
export const load: LayoutLoad = async ({ fetch, url }) => {
  const recovery = browser && document.querySelector<HTMLMetaElement>('meta[name="pixiviz-recovery"]');
  const data: PageBoot = recovery
    ? resume(recovery.content)
    : await (await fetch('/boot', { credentials: 'omit', headers: { 'x-pixiviz': '1' } })).json();
  if (data.restricted && url.pathname !== '/anti-share') redirect(307, '/anti-share');
  return { boot: data.boot, siteOrigin: data.siteOrigin };
};
