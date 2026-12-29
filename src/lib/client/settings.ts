import { automatic, type Preferences } from '#lib/api.ts';

export type Theme = 'system' | 'dark' | 'light' | 'auto';
export const themes: Record<Theme, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
  auto: '定时',
};
export type Templates = { singleFileName: string; multiFileName: string };

export function get(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function set(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* preferences can live in memory */
  }
}
function getObject(key: string) {
  try {
    return JSON.parse(get(key) || '{}') || {};
  } catch {
    return {};
  }
}
export function readTheme(): Theme {
  const theme = get('pixiviz-theme');
  if (theme && Object.hasOwn(themes, theme)) return theme as Theme;
  const previous = get('enable-dark');
  if (previous === 'false') return 'light';
  if (previous === 'true') return get('dark-persist') === 'true' ? 'dark' : 'auto';
  return 'system';
}
export function templates(): Templates {
  const raw = getObject('download-settings');
  return {
    singleFileName: (typeof raw.singleFileName === 'string' && raw.singleFileName.trim()) || '{title}-{id}',
    multiFileName:
      (typeof raw.multiFileName === 'string' && raw.multiFileName.trim()) || '{title}-{id}-{index}',
  };
}
export function choices(): Preferences {
  const raw = getObject('pixiviz-nodes');
  const result = automatic();
  for (const key of Object.keys(result) as (keyof Preferences)[]) {
    if (typeof raw[key] === 'string') result[key] = raw[key];
  }
  return result;
}

export function applyTheme(theme: Theme) {
  const hour = new Date().getHours();
  const dark =
    theme === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
      : theme === 'auto'
        ? hour < 6 || hour >= 18
        : theme === 'dark';
  document.documentElement.setAttribute('theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#151519' : '#ffffff');
}
