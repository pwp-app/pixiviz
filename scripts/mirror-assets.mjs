// Publish only client code from the exact prebuilt release and record its
// manifest so the JinDan Worker can garbage-collect superseded assets after
// the retention window without ever expiring the active build.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const [bucket, ...flags] = process.argv.slice(2);
const allowedFlags = new Set(['--remote', '--prune']);
const remote = flags.includes('--remote');
const prune = flags.includes('--prune');
if (
  !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket || '') ||
  flags.some((flag) => !allowedFlags.has(flag)) ||
  new Set(flags).size !== flags.length ||
  (prune && !remote)
) {
  throw new Error('Usage: node scripts/mirror-assets.mjs <bucket> [--remote] [--prune]');
}
const root = '.cloudflare/output/v1/workers/default/assets';
const worker = readFileSync(join(root, 'service-worker.js'), 'utf8');
const { version } = JSON.parse(readFileSync(join(root, '_app/version.json'), 'utf8'));
if (typeof version !== 'string' || !version) throw new Error('Missing client build version');
const prefix = '_app/immutable/';
const keys = readdirSync(join(root, prefix), { recursive: true })
  .map((path) => prefix + path.replaceAll('\\', '/'))
  .filter((key) => /\.(?:js|css)$/.test(key))
  .sort();
if (!keys.length) throw new Error('Missing client code');
for (const key of keys) {
  const bytes = readFileSync(join(root, key));
  const digest = createHash('sha256').update(bytes).digest('base64');
  if (!worker.includes('/' + key) || !worker.includes(digest))
    throw new Error('Unverified client asset: ' + key);
}
console.log('Checked %d immutable files for %s (version %s)', keys.length, bucket, version);

if (remote) {
  const exec = promisify(execFile);
  const cli = resolve('node_modules/wrangler/bin/wrangler.js');
  async function wrangler(args, attempts = 3) {
    for (let i = 0; i < attempts; i++) {
      try {
        return await exec(process.execPath, [cli, ...args], { maxBuffer: 8 * 1024 * 1024 });
      } catch (error) {
        if (i + 1 === attempts) throw error;
        await delay(600 * (i + 1));
      }
    }
  }

  let previousFiles = [];
  const temp = mkdtempSync(join(tmpdir(), 'pixiviz-mirror-'));
  try {
    if (prune) {
      const prevPath = join(temp, 'previous-immutable.json');
      try {
        await wrangler(
          ['r2', 'object', 'get', bucket + '/immutable.json', '--remote', '--file', prevPath],
          1,
        );
        const parsed = JSON.parse(readFileSync(prevPath, 'utf8'));
        if (Array.isArray(parsed?.files)) {
          previousFiles = parsed.files.filter(
            (key) => typeof key === 'string' && key.startsWith(prefix) && /\.(?:js|css)$/.test(key),
          );
        }
      } catch {
        /* first manifest upload or no previous manifest */
      }
    }

    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next < keys.length) {
          const key = keys[next++];
          await wrangler([
            'r2',
            'object',
            'put',
            bucket + '/' + key,
            '--remote',
            '--file',
            join(root, key),
            '--content-type',
            key.endsWith('.js') ? 'application/javascript' : 'text/css',
          ]);
        }
      }),
    );

    const manifestPath = join(temp, 'immutable.json');
    writeFileSync(manifestPath, JSON.stringify({ version, uploadedAt: Date.now(), files: keys }) + '\n');
    await wrangler([
      'r2',
      'object',
      'put',
      bucket + '/immutable.json',
      '--remote',
      '--file',
      manifestPath,
      '--content-type',
      'application/json',
    ]);
    console.log('Uploaded %d files and immutable.json to %s', keys.length, bucket);

    if (prune && previousFiles.length) {
      const active = new Set(keys);
      const obsolete = previousFiles.filter((key) => !active.has(key));
      let index = 0;
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (index < obsolete.length) {
            const key = obsolete[index++];
            await wrangler(['r2', 'object', 'delete', bucket + '/' + key, '--remote']);
          }
        }),
      );
      console.log('Pruned %d superseded files from %s', obsolete.length, bucket);
    }
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}
