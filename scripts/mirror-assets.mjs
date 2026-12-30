// Publish only client code from the exact prebuilt release. Keep earlier
// objects available for tabs that have not activated the newest SW yet.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [bucket, flag, ...extra] = process.argv.slice(2);
if (
  !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket || '') ||
  (flag && flag !== '--remote') ||
  extra.length
) {
  throw new Error('Usage: node scripts/mirror-assets.mjs <bucket> [--remote]');
}
const root = '.cloudflare/output/v1/workers/default/assets';
const worker = readFileSync(join(root, 'service-worker.js'), 'utf8');
const prefix = '_app/immutable/';
const keys = readdirSync(join(root, prefix), { recursive: true })
  .map((path) => prefix + path.replaceAll('\\', '/'))
  .filter((key) => /\.(?:js|css)$/.test(key));
if (!keys.length) throw new Error('Missing client code');
for (const key of keys) {
  const bytes = readFileSync(join(root, key));
  const digest = createHash('sha256').update(bytes).digest('base64');
  if (!worker.includes('/' + key) || !worker.includes(digest))
    throw new Error('Unverified client asset: ' + key);
}
console.log('Checked %d immutable files for %s', keys.length, bucket);
if (flag === '--remote') {
  const run = promisify(execFile);
  const cli = resolve('node_modules/wrangler/bin/wrangler.js');
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < keys.length) {
        const key = keys[next++];
        await run(process.execPath, [
          cli,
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
  console.log('Uploaded %d files to %s', keys.length, bucket);
}
