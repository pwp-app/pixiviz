// cf d1 query has no local implementation. Wrangler can talk to the same
// Miniflare state when given its local database ID and persistence directory.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { test: { type: 'boolean' }, file: { type: 'string' }, sql: { type: 'string' } },
});
if (!!values.file === !!values.sql) throw new Error('Supply exactly one of --file or --sql');
const folder = mkdtempSync(join(tmpdir(), 'pv-local-'));
try {
  const config = join(folder, 'wrangler.jsonc');
  const id = '00000000-0000-4000-8000-00000000000' + (values.test ? '3' : '2');
  writeFileSync(
    config,
    JSON.stringify({
      name: 'pixiviz-local',
      compatibility_date: '2026-12-17',
      d1_databases: [{ binding: 'DB', database_name: 'pixiviz-local', database_id: id }],
    }),
  );
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
  const result = spawnSync(
    process.execPath,
    [
      resolve('node_modules/wrangler/bin/wrangler.js'),
      'd1',
      'execute',
      'pixiviz-local',
      '--local',
      '--config',
      config,
      '--persist-to',
      resolve('.cloudflare/state'),
      '--json',
      ...(values.file ? ['--file', resolve(values.file)] : ['--command', values.sql]),
    ],
    { env, stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(folder, { force: true, recursive: true });
}
