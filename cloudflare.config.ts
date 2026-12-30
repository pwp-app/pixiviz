import { bindings, defineConfig } from 'cf/config';

const optionalSecrets = [
  'AUTH_SECRET_PREVIOUS',
  'PIXIV_TOKEN_POOL',
  'PIXIV_ACCESS_TOKEN',
  'PIXIV_REFRESH_TOKEN',
  'PIXIV_CLIENT_ID',
  'PIXIV_CLIENT_SECRET',
  'PIXIV_HASH_SECRET',
  'TOKEN_ENCRYPTION_KEY',
  'OPENROUTER_API_KEY',
  'RISK_HASH_KEY',
  'NODE_AUTH_SECRET',
  'PROBE_KEY',
];
const settings = [
  'PIXIV_USER_AGENT',
  'IMAGE_CACHE_MAX_BYTES',
  'DECISION_MODE',
  'DECISION_MODEL',
  'DECISION_SAMPLE',
  'DECISION_DAILY_LIMIT',
  'DECISION_FREE_DAILY_LIMIT',
  'DECISION_PAID_DAILY_LIMIT',
  'RECOMMENDATIONS',
  'SEARCH_DISABLED',
  'PUBLIC_DIRECTORY',
  'PUBLIC_NODE',
  'PUBLIC_NODE_REVISION',
  'JINDAN_MIRRORS',
  'JINDAN_RECOVERY_MIRROR',
  'ALLOWED_ORIGINS',
  'SPONSOR_API',
];

export default defineConfig(({ mode }) => {
  const local = mode === 'development' || mode === 'test' || mode === 'preview';
  const value = (name: string) => process.env['PIXIVIZ_' + name] || (local ? process.env[name] : undefined);
  const revision = value('PUBLIC_NODE_REVISION');
  if (revision && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(revision))
    throw new Error('Invalid PIXIVIZ_PUBLIC_NODE_REVISION');
  const names = (process.env.PIXIVIZ_SECRETS || '').split(',').map((key) => key.trim());
  const mail = process.env.PIXIVIZ_MAIL_FROM;
  const store = value('API_STORAGE') || 'd1';
  const artworks = value('ARTWORK_STORAGE') || 'off';
  if (!['off', 'r2'].includes(artworks)) throw new Error('Invalid PIXIVIZ_ARTWORK_STORAGE');
  const domains = local
    ? []
    : (process.env.PIXIVIZ_DOMAINS || '')
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean);
  for (const host of domains) {
    if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))
      throw new Error('PIXIVIZ_DOMAINS must contain bare domain names');
  }
  const allowedOrigins =
    value('ALLOWED_ORIGINS') ||
    (domains.length ? domains.map((host) => 'https://' + host).join(',') : undefined);
  const env = {
    ...(domains[0] ? { SITE_ORIGIN: bindings.text('https://' + domains[0]) } : {}),
    ...(allowedOrigins ? { ALLOWED_ORIGINS: bindings.text(allowedOrigins) } : {}),
    DB: bindings.d1({
      name: 'pixiviz',
      id:
        mode === 'test'
          ? '00000000-0000-4000-8000-000000000003'
          : local
            ? '00000000-0000-4000-8000-000000000002'
            : process.env.PIXIVIZ_DB_ID,
    }),
    ...(local || mail
      ? {
          EMAIL: bindings.sendEmail(),
          AUTH_SECRET: bindings.secret(),
          EMAIL_FROM: mail ? bindings.text(mail) : bindings.secret(),
        }
      : {}),
    ...(store === 'r2' ? { ARCHIVE: bindings.r2({ name: 'pixiviz-api' }) } : {}),
    ...(artworks === 'r2' && store !== 'off'
      ? {
          ARTWORKS: bindings.r2({ name: 'pixiviz-artworks' }),
          ARTWORK_DAILY_LIMIT: bindings.text(value('ARTWORK_DAILY_LIMIT') || 'auto'),
        }
      : {}),
    API_STORAGE: bindings.text(store),
    API_SNAPSHOT_DAILY_LIMIT: bindings.text(value('API_SNAPSHOT_DAILY_LIMIT') || 'auto'),
    PIXIV_MODE: bindings.text(value('PIXIV_MODE') || 'auto'),
    ...Object.fromEntries(
      optionalSecrets
        .filter((key) => names.includes(key) || (local && process.env[key]))
        .map((key) => [key, bindings.secret()]),
    ),
    ...Object.fromEntries(
      settings.filter((key) => value(key)).map((key) => [key, bindings.text(value(key)!)]),
    ),
  };
  return {
    worker: {
      name: 'pixiviz',
      ...(domains.length ? { domains, workersDev: false, previewUrls: false } : {}),
      compatibilityFlags: ['nodejs_compat'],
      compatibilityDate: '2026-12-17',
      env,
    },
  };
});
