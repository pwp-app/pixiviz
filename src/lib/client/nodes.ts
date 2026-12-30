import { limitedText } from '#core/http.ts';
import type { Preferences, Service } from '../api';
import type { Site } from '../directory';

const ping = '/v1/ping';
const health = '/image/health';
const endpoint = (key: Service, origin: string) => origin + (key === 'api' ? ping : health);
const manual = (paths: string[], choice: string) => choice === 'local' || paths.includes(choice);
type Sample = { status: number | 'cooldown' | undefined; until: number };

export function terminal(status: number, reason = '') {
  return (
    (status >= 300 && status < 500) ||
    /^(?:authorization_|moderation_|filtered|search_disabled|rate_limited)/.test(reason)
  );
}

export async function denied(response: Response) {
  if (terminal(response.status)) {
    void response.body?.cancel();
    return true;
  }
  try {
    return terminal(response.status, JSON.parse(await limitedText(response, 2048))?.error);
  } catch {
    return false;
  }
}

// A browser session holds only public health URLs and recent timings. Image
// previews and downloads share a handler, but the same host's API may be down.
export class NodeHealth {
  #samples = new Map<string, Sample>();
  #targets = new Set<string>();
  #active?: AbortController;
  changed?: () => void;

  constructor(
    private request: typeof fetch = fetch,
    private now = Date.now,
  ) {}

  status(key: Service, origin: string) {
    const sample = this.#samples.get(endpoint(key, origin));
    if (sample && sample.until > this.now()) return sample.status;
  }

  rank(key: Service, paths: string[]) {
    const scores = paths.map((origin) => ({ origin, ms: this.status(key, origin) }));
    const latency = (ms: Sample['status']) => (typeof ms === 'number' ? ms : Infinity);
    return scores
      .filter(({ ms }) => ms !== 'cooldown')
      .sort((a, b) => latency(a.ms) - latency(b.ms))
      .map(({ origin }) => origin);
  }

  failed(key: Service, origin: string) {
    const url = endpoint(key, origin);
    if (!this.#targets.has(url) || this.status(key, origin) === 'cooldown') return;
    this.#samples.set(url, { status: 'cooldown', until: this.now() + 60000 });
    this.changed?.();
  }

  stop() {
    this.#active?.abort();
    this.#active = undefined;
  }

  // Called by the site's existing directory refresh, with no extra timer.
  async refresh(site: Site, choices: Preferences, enabled = true) {
    const targets = new Set<string>();
    if (enabled && !site.settings.maintenance && site.expiresAt > this.now()) {
      for (const key of ['api', 'images', 'downloads'] as const) {
        const paths = site.services[key] || [];
        if (paths.length < 2 || manual(paths, choices[key])) continue;
        for (const origin of paths) targets.add(endpoint(key, origin));
      }
    }
    if (
      this.#active &&
      targets.size === this.#targets.size &&
      [...targets].every((url) => this.#targets.has(url))
    )
      return;
    this.stop();
    this.#targets = targets;
    for (const url of this.#samples.keys()) if (!targets.has(url)) this.#samples.delete(url);
    const queue = [...targets].filter((url) => (this.#samples.get(url)?.until ?? 0) <= this.now());
    if (!queue.length) return;
    const controller = (this.#active = new AbortController());
    const worker = async () => {
      while (!controller.signal.aborted && site.expiresAt > this.now()) {
        const url = queue.shift();
        if (!url) return;
        const previous = this.#samples.get(url);
        if (previous && previous.until > this.now()) continue;
        const start = this.now();
        let status: Sample['status'];
        try {
          const { request } = this;
          const response = await request(url, {
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]),
          });
          if (!response.ok) {
            if (!(await denied(response))) status = 'cooldown';
          } else {
            const data = JSON.parse(await limitedText(response, 2048));
            const ok = url.endsWith(ping)
              ? data?.pong === 1
              : data?.ok === true && data.service === 'image-proxy';
            status = ok ? Math.max(0, this.now() - start) : 'cooldown';
          }
        } catch {
          status = 'cooldown';
        }
        // A newer failure from a real request takes precedence over this probe.
        if (controller.signal.aborted || this.#samples.get(url) !== previous) continue;
        this.#samples.set(url, { status, until: this.now() + (status === 'cooldown' ? 60000 : 300000) });
        this.changed?.();
      }
    };
    await Promise.all([worker(), worker()]);
    if (this.#active === controller) this.#active = undefined;
  }
}

export const healthChecks = typeof window === 'undefined' ? undefined : new NodeHealth();

export function nodes(site: Site, key: Service, preferred = '', checks = healthChecks) {
  const paths = site.expiresAt > Date.now() ? site.services[key] || [] : [];
  if (preferred === 'local') return ['', ...paths];
  if (paths.includes(preferred)) return [preferred, ...paths.filter((path) => path !== preferred)];
  const ranked = paths.length > 1 && checks ? checks.rank(key, paths) : paths;
  if (key === 'api' && site.viaSite && paths.includes(site.viaSite))
    return ['', ...ranked.filter((origin) => origin !== site.viaSite)];
  return ranked;
}
