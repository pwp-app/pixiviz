import { initialState } from '../tests/browser-state';
import config from '../playwright.config';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Keep simulated mail isolated from real dev sessions. Read no secrets from
// chat, the production Worker or the developer's browser profile.
const temp = mkdtempSync(join(tmpdir(), 'pv-e2e-'));
const env = {
  ...process.env,
  TMPDIR: temp,
  TEMP: temp,
  TMP: temp,
  PIXIVIZ_TEST_MAIL: temp,
  AUTH_SECRET: randomBytes(32).toString('base64'),
  EMAIL_FROM: 'tests@example.com',
  PIXIVIZ_MAIL_FROM: 'tests@example.com',
  PIXIVIZ_API_STORAGE: 'd1',
  PIXIVIZ_PIXIV_MODE: 'web',
  PIXIVIZ_DECISION_MODE: 'off',
  PIXIVIZ_SECRETS: '',
};
const runner = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function run(args: string[]) {
  const status = spawnSync(runner, args, { env, stdio: 'inherit' }).status;
  if (status !== 0) throw new Error('Failed to run npm ' + args.join(' '));
}
try {
  run(['run', 'db:test']);
  run(['run', 'build:test']);
  // The search fixture is fresh for five minutes. Start each browser with
  // a fresh database snapshot, even on a slow single-worker CI runner.
  const args = process.argv.slice(2);
  const runs = args.length ? [args] : config.projects!.map((project) => ['--project=' + project.name]);
  for (const options of runs) {
    const sql = join(temp, 'initial.sql');
    writeFileSync(sql, await initialState());
    run(['run', 'db:query', '--', '--test', '--file', sql]);
    run(['exec', '--', 'playwright', 'test', ...options]);
  }
} finally {
  rmSync(temp, { force: true, recursive: true });
}
