import './filter.node';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { api, type ApiEnv } from '../core/pixiv/api';
import type { Database } from '../core/pixiv/token';
import schema from '../migrations/0001_pixiv.sql';
import reviewSchema from '../migrations/0003_review_pixiv.sql';
import catalogSchema from '../migrations/0004_catalog_pixiv.sql';
import artistSchema from '../migrations/0005_artist_pixiv.sql';
import withdrawalSchema from '../migrations/0006_withdrawals_pixiv.sql';
import topicSchema from '../migrations/0009_topics_pixiv.sql';
import budgetSchema from '../migrations/0010_cache_budget_pixiv.sql';
import artworkSchema from '../migrations/0011_artworks_pixiv.sql';
import { serve } from './http';
import { withdrawalServer } from './withdrawals';
import { withdrawalLifetime } from '../core/pixiv/catalog';

const root = process.env.DATA_DIR || './data';
mkdirSync(root, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(root, 'api.sqlite'));
db.exec(
  'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32000; PRAGMA busy_timeout=5000;',
);
db.exec(schema);
db.exec(reviewSchema);
db.exec(catalogSchema);
db.exec(artistSchema);
db.exec(withdrawalSchema);
db.exec(budgetSchema);
db.exec(artworkSchema);
db.exec('BEGIN IMMEDIATE;\n' + topicSchema + '\nCOMMIT;');

const DB: Database = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      bind: (...args) => ({
        async first<T>() {
          return (stmt.get(...args) as T | undefined) ?? null;
        },
        async all<T>() {
          return { results: stmt.all(...args) as T[] };
        },
        async run() {
          return { meta: { changes: Number(stmt.run(...args).changes) } };
        },
      }),
    };
  },
};
function tokenKey() {
  if (process.env.TOKEN_ENCRYPTION_KEY || (!process.env.PIXIV_REFRESH_TOKEN && !process.env.PIXIV_TOKEN_POOL))
    return process.env.TOKEN_ENCRYPTION_KEY;
  const path = join(root, 'oauth.key');
  try {
    writeFileSync(path, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return readFileSync(path, 'utf8').trim();
}

const env: ApiEnv = { ...process.env, DB, TOKEN_ENCRYPTION_KEY: tokenKey() };
function startWithdrawals() {
  if (process.env.WITHDRAWAL_CHECKS !== '1') return;
  const denied = db.prepare('SELECT 1 FROM art_withdrawals WHERE id=? AND checked>=?');
  return withdrawalServer(
    (id) => !!denied.get(id, Math.floor(Date.now() / 1000) - withdrawalLifetime),
  ).listen(8081, process.env.HOST || '0.0.0.0');
}
const checks = startWithdrawals();
serve((request, client) => api(request, env, client)).once('close', () => {
  if (checks) checks.close(() => db.close());
  else db.close();
});
