import { getContext, setContext } from 'svelte';
import { dev } from '$app/env';
import { discover } from '#jindan';
import { decodeSettings, publicDirectory, type Boot, type Site, type Notice } from '#lib/directory.ts';
import { automatic, nodes, publish, type Service } from '#lib/api.ts';
import { applyTheme, choices, get, readTheme, set, templates, type Theme } from './settings';
import { UserLibrary } from './library.svelte';
import { Downloads } from './downloads.svelte';
import { healthChecks } from './nodes';
import { enableApiCache, isWorkSuppressed, onSuppressed, resetApiCache } from './api-cache';

export type Panel =
  | 'settings'
  | 'account'
  | 'downloads'
  | 'data'
  | 'notices'
  | 'install'
  | 'import'
  | 'nodes'
  | 'search'
  | null;
type InstallEvent = Event & { prompt: () => Promise<void> };

export class AppState {
  #boot: Boot;
  mail: boolean;
  #dismiss?: ReturnType<typeof setTimeout>;
  #controller?: AbortController;
  #last = 0;
  #feedAt = 0;
  #feed?: AbortController;
  #published = $state.raw<Notice[]>([]);
  loadingNotices = $state(false);
  noticeIssue = $state(false);
  #abort?: AbortController;
  panel = $state<Panel>(null);
  historyDepth = 0;
  toast = $state('');
  config = $state.raw<Site>(publicDirectory({}, 0));
  settings = $derived(this.config.settings);
  theme = $state<Theme>('system');
  templates = $state({ singleFileName: '{title}-{id}', multiFileName: '{title}-{id}-{index}' });
  choices = $state(automatic());
  #healthVersion = $state(0);
  #blockedVersion = $state(0);
  isBlocked(id: number) {
    void this.#blockedVersion;
    return isWorkSuppressed(id);
  }
  // Read the latest ranking for new work, without invalidating every image
  // in the gallery when a background measurement finishes.
  images = $derived(nodes(this.config, 'images', this.choices.images));
  get files() {
    return nodes(this.config, 'downloads', this.choices.downloads);
  }
  nodeStatus(key: Service, origin: string) {
    void this.#healthVersion;
    const paths = this.config.services[key] || [];
    const choice = this.choices[key];
    if (paths.length > 1 && choice !== 'local' && !paths.includes(choice))
      return healthChecks?.status(key, origin);
  }
  online = $state(true);
  installed = $state(false);
  installEvent = $state.raw<InstallEvent>();
  update = $state.raw<ServiceWorker>();
  read = $state<string[]>([]);
  notices = $derived.by(() => {
    const seen = new Set<string>();
    return [...this.#published, ...this.settings.announcements].filter(
      (item) => (!item.expires || item.expires > this.now) && !seen.has(item.id) && seen.add(item.id),
    );
  });
  unread = $derived(this.notices.filter((item) => !this.read.includes(item.id)));
  discovery = $state('initial');
  now = $state(Date.now());
  user = new UserLibrary((message) => this.notify(message));
  downloads = new Downloads((message) => this.notify(message));
  constructor(boot: Boot) {
    this.#boot = boot;
    this.mail = boot.mail;
    this.config = boot.directory;
    if (boot.recovered) {
      this.discovery = boot.recovered;
      this.#last = Date.now();
    }
  }

  notify(message: string) {
    this.toast = message;
    clearTimeout(this.#dismiss);
    this.#dismiss = setTimeout(() => (this.toast = ''), 3100);
  }
  seen(id?: string) {
    const next = id ? [id] : this.notices.map((item) => item.id);
    this.read = [...new Set([...next, ...this.read])].slice(0, 100);
    set('pixiviz-notices', JSON.stringify(this.read));
  }

  async checkNotices(force = false) {
    if (!this.online || (!force && (document.hidden || this.#feed || Date.now() - this.#feedAt < 180000)))
      return;
    this.#feed?.abort();
    const controller = (this.#feed = new AbortController());
    this.#feedAt = Date.now();
    this.loadingNotices = true;
    try {
      const init: RequestInit & { priority?: 'low' } = {
        credentials: 'omit',
        mode: 'same-origin',
        redirect: 'error',
        cache: 'no-cache',
        priority: 'low',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      };
      const response = await fetch('/announcements', init);
      if (!response.ok) throw new Error('notices_unavailable');
      const value = await response.json();
      if (!Array.isArray(value?.announcements)) throw new Error('notices_unavailable');
      if (!controller.signal.aborted) {
        this.now = Date.now();
        this.#published = decodeSettings(value).announcements;
        this.noticeIssue = false;
      }
    } catch {
      if (!controller.signal.aborted) this.noticeIssue = true;
    } finally {
      if (this.#feed === controller) {
        this.loadingNotices = false;
        this.#feed = undefined;
      }
    }
  }
  preference(theme: Theme) {
    this.theme = theme;
    set('pixiviz-theme', theme);
    applyTheme(theme);
  }
  choose(key: Service, value: string) {
    this.choices[key] = value;
    set('pixiviz-nodes', JSON.stringify(this.choices));
    if (key === 'api') void resetApiCache();
    publish(this.config, this.choices);
  }
  #read() {
    this.theme = readTheme();
    applyTheme(this.theme);
    this.templates = templates();
    this.choices = choices();
    try {
      const read = JSON.parse(get('pixiviz-notices') || '[]');
      if (Array.isArray(read)) this.read = read.filter((id) => typeof id === 'string').slice(0, 100);
    } catch {
      /* ignore old notice records */
    }
    publish(this.config, this.choices);
  }
  async refresh() {
    if (this.#controller) return;
    this.#last = Date.now();
    const controller = (this.#controller = new AbortController());
    let cache;
    try {
      cache = localStorage;
    } catch {
      /* no persistent storage */
    }
    try {
      const result = await discover({
        app: 'pixiviz',
        origin: location.origin,
        endpoints: this.#boot.endpoints,
        cache,
        signal: controller.signal,
        initial: this.config,
        decode: decodeSettings,
      });
      this.config = { ...result.directory, viaSite: this.#boot.directory.viaSite };
      this.discovery = result.source;
      publish(this.config, this.choices);
    } catch {
      if (this.config.expiresAt <= Date.now()) {
        this.config = publicDirectory({}, 0);
        this.discovery = 'expired';
        publish(this.config, this.choices);
      }
    } finally {
      this.#controller = undefined;
    }
  }

  async #worker(signal: AbortSignal) {
    if (dev || !('serviceWorker' in navigator)) return;
    try {
      const registration = await navigator.serviceWorker.register('/service-worker.js', {
        type: 'module',
        updateViaCache: 'none',
      });
      if (signal.aborted) return;
      // A registration shared with another tab may have started installing
      // before register() resolved. Observe both current and future updates.
      const watched = new WeakSet<ServiceWorker>();
      const watch = (worker: ServiceWorker | null) => {
        if (!worker || watched.has(worker)) return;
        watched.add(worker);
        const changed = () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) this.update = worker;
          else if (this.update === worker) this.update = undefined;
        };
        worker.addEventListener('statechange', changed, { signal });
        changed();
      };
      registration.addEventListener('updatefound', () => watch(registration.installing), { signal });
      watch(registration.waiting);
      watch(registration.installing);
      // Only the tab whose reader accepted the prompt should reload.
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          if (this.update && this.update !== registration.waiting) this.update = undefined;
        },
        { signal },
      );
    } catch {
      /* no offline mode if service workers are unavailable */
    }
  }
  activate() {
    const worker = this.update;
    if (worker?.state !== 'installed' || this.downloads.running) return;
    this.update = undefined;
    // controllerchange may fire during activation, before the new worker
    // has finished claiming clients and retiring old caches (notably WebKit).
    const signal = this.#abort?.signal;
    const reload = () => {
      if (worker.state !== 'activated' || navigator.serviceWorker.controller !== worker) return;
      worker.removeEventListener('statechange', reload);
      navigator.serviceWorker.removeEventListener('controllerchange', reload);
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', reload, { signal });
    worker.addEventListener('statechange', reload, { signal });
    worker.postMessage('activate');
  }
  mount() {
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    enableApiCache();
    const unsubscribeBlocked = onSuppressed(() => this.#blockedVersion++);
    if (healthChecks) healthChecks.changed = () => this.#healthVersion++;
    this.#read();
    void this.user.open();
    this.online = navigator.onLine;
    this.installed =
      matchMedia('(display-mode: standalone)').matches ||
      !!(navigator as Navigator & { standalone?: boolean }).standalone;
    if (!this.#boot.recovered || this.config.expiresAt <= Date.now()) void this.refresh();
    void this.#worker(signal);
    void this.checkNotices();
    const wake = (event?: Event) => {
      if (document.visibilityState !== 'visible') return healthChecks?.stop();
      this.online = navigator.onLine;
      this.now = Date.now();
      void this.checkNotices();
      if (this.theme === 'auto') applyTheme(this.theme);
      if (this.now - this.#last > 60000 || this.config.expiresAt <= this.now) void this.refresh();
      else publish(this.config, this.choices);
      if (
        this.online &&
        this.user.ready &&
        (event || this.user.pending || this.now - this.user.data.syncedAt >= 60000)
      )
        void this.user.sync();
    };
    const timer = setInterval(wake, 60000);
    window.addEventListener(
      'online',
      (event) => {
        this.#last = this.#feedAt = 0;
        wake(event);
      },
      { signal },
    );
    window.addEventListener(
      'offline',
      () => {
        this.online = false;
        healthChecks?.stop();
      },
      { signal },
    );
    window.addEventListener('storage', () => this.#read(), { signal });
    document.addEventListener('visibilitychange', wake, { signal });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(this.theme), {
      signal,
    });
    window.addEventListener(
      'beforeinstallprompt',
      (event) => {
        event.preventDefault();
        this.installEvent = event as InstallEvent;
      },
      { signal },
    );
    window.addEventListener(
      'appinstalled',
      () => {
        this.installed = true;
        this.installEvent = undefined;
      },
      { signal },
    );
    return () => {
      unsubscribeBlocked();
      clearInterval(timer);
      if (healthChecks) {
        healthChecks.stop();
        healthChecks.changed = undefined;
      }
      clearTimeout(this.#dismiss);
      this.user.close();
      this.downloads.destroy();
      this.#abort?.abort();
      this.#controller?.abort();
      this.#feed?.abort();
    };
  }
}

const key = Symbol('pixiviz');
export const init = (boot: Boot) => setContext(key, new AppState(boot));
export const context = () => getContext<AppState>(key);
