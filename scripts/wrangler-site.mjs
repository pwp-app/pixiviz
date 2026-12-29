// Convert the adapter's prebuilt Worker without rebundling its WASM imports.
// Keep deployment bindings in cloudflare.config.ts as the single source of truth.
import { convertToWranglerConfig } from '@cloudflare/config';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = '.cloudflare/output/v1/workers/default';
const worker = JSON.parse(readFileSync(join(root, 'worker.config.json'), 'utf8'));
const config = convertToWranglerConfig({
  worker: { ...worker, entrypoint: 'bundle/' + worker.manifest.mainModule },
});
assert.equal(config.name, 'pixiviz');
const db = config.d1_databases?.find((binding) => binding.binding === 'DB');
assert.match(db?.database_id || '', /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i, 'Set PIXIVIZ_DB_ID');
assert.ok(!db.database_id.startsWith('00000000-0000-4000-8000-'), 'Local D1 ID is invalid for deployment');
assert.ok(
  config.routes?.length && config.routes.every((route) => route.custom_domain),
  'Set PIXIVIZ_DOMAINS',
);
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert.equal(config.assets.binding, 'ASSETS');
db.migrations_dir = relative(root, 'migrations');
config.assets.directory = './assets';
config.no_bundle = true;
config.find_additional_modules = true;
config.base_dir = './bundle';
config.rules = [
  { type: 'ESModule', globs: ['**/*.js'], fallthrough: false },
  { type: 'CompiledWasm', globs: ['**/*.wasm'], fallthrough: false },
];
const file = join(root, 'wrangler.json');
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
console.log('Wrangler configuration written to %s for %s', file, worker.domains.join(', '));
