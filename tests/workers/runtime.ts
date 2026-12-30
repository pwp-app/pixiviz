import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { unstable_readConfig, unstable_splitSqlQuery } from 'wrangler';
import { Miniflare, type WorkerOptions } from 'miniflare';

type Config = WorkerOptions['config'];
type Manifest = NonNullable<Config['manifest']>;
const platform = resolve('.cloudflare/output/v1/workers/default');
const MiB = 1024 * 1024;

// https://developers.cloudflare.com/workers/platform/limits/
function checkAssets(directory: string) {
  let files = 0;
  for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
    const info = statSync(join(directory, file));
    if (!info.isFile()) continue;
    assert.ok(info.size <= 25 * MiB, file + ' exceeds the static asset size limit');
    files++;
  }
  assert.ok(files > 0 && files <= 20000, 'Invalid asset count for Workers Free');
}

// Run the output of the actual deployment tools, including their WASM imports.
// Module paths are relative to the bundle root on every platform.
function manifest(root: string, mainModule: string): Manifest {
  const modules: Manifest['modules'] = {};
  let size = 0;
  let wasm = 0;
  let renderers = 0;
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(m?js|wasm)$/.test(file)) continue;
    const type = file.endsWith('.wasm') ? 'wasm' : 'esm';
    const contents = readFileSync(join(root, file));
    if (type === 'wasm') {
      if (file.includes('takumi_wasm_bg')) {
        assert.ok(
          contents.equals(readFileSync(new URL(import.meta.resolve('@takumi-rs/wasm/takumi_wasm_bg.wasm')))),
        );
        renderers++;
      } else {
        assert.deepEqual(contents, readFileSync('core/safety/filter.wasm'));
        wasm++;
      }
    }
    size += contents.byteLength;
    modules[file.replaceAll('\\', '/')] = { type, contents };
  }
  assert.equal(wasm, mainModule === 'worker-jindan.js' ? 0 : 1, 'Unexpected moderation module count');
  assert.equal(renderers, root === join(platform, 'bundle') ? 1 : 0, 'Only the site renders OG images');
  assert.ok(size <= 64 * MiB, 'Uncompressed Worker exceeds the size limit');
  assert.ok(modules[mainModule], 'Missing Worker entry module');
  return { mainModule, modules };
}

export function site(): Config {
  const output = JSON.parse(readFileSync(join(platform, 'worker.config.json'), 'utf8'));
  checkAssets(join(platform, 'assets'));
  const env = output.env;
  assert.equal(env.DB?.type, 'd1');
  assert.equal(env.ASSETS?.type, 'assets');
  assert.equal(env.API_STORAGE?.value, process.env.PIXIVIZ_API_STORAGE || 'd1');
  assert.equal(env.API_SNAPSHOT_DAILY_LIMIT?.value, process.env.PIXIVIZ_API_SNAPSHOT_DAILY_LIMIT || 'auto');
  assert.ok(!Object.values(env).some((binding) => (binding as { type: string }).type === 'images'));
  assert.equal(env.ARCHIVE?.type, env.API_STORAGE.value === 'r2' ? 'r2' : undefined);
  assert.equal(
    env.ARTWORKS?.type,
    process.env.PIXIVIZ_ARTWORK_STORAGE === 'r2' && env.API_STORAGE.value !== 'off' ? 'r2' : undefined,
  );
  if (process.env.PIXIVIZ_MAIL_FROM) {
    assert.equal(env.EMAIL?.type, 'send-email');
    assert.equal(env.EMAIL_FROM?.type, 'text');
    assert.equal(env.AUTH_SECRET?.type, 'secret');
  }
  return {
    name: output.name,
    compatibilityDate: output.compatibilityDate,
    compatibilityFlags: output.compatibilityFlags,
    manifest: manifest(join(platform, 'bundle'), output.manifest.mainModule),
    // Miniflare also supports asset-only projects and defaults to that mode.
    assets: {
      ...output.assets,
      directory: join(platform, 'assets'),
      hasUserWorker: !!output.manifest.mainModule,
    },
    env,
  };
}

export function standalone(kind: 'api' | 'image' | 'jindan', target: string, date: string): Config {
  const config = resolve('deploy/wrangler.' + kind + '.jsonc');
  const options = unstable_readConfig({ config }, { hideWarnings: true });
  assert.ok(options.main && options.name);
  assert.equal(options.compatibility_date, date, 'Keep all deployment targets on the same runtime');
  execFileSync(
    process.execPath,
    [
      resolve('node_modules/wrangler/bin/wrangler.js'),
      'deploy',
      '--dry-run',
      '--config',
      config,
      '--outdir',
      target,
    ],
    {
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
      stdio: 'inherit',
    },
  );
  const main = basename(options.main, '.ts') + '.js';
  const env: NonNullable<Config['env']> = {};
  for (const [key, value] of Object.entries(options.vars)) {
    assert.equal(typeof value, 'string');
    env[key] = { type: 'text', value: String(value) };
  }
  for (const entry of options.d1_databases) {
    env[entry.binding] = { type: 'd1', name: entry.database_name };
    assert.equal(entry.migrations_pattern, '../migrations/*_pixiv.sql');
  }
  for (const entry of options.r2_buckets) env[entry.binding] = { type: 'r2', name: entry.bucket_name };
  if (kind === 'jindan') {
    assert.deepEqual(Object.keys(env).sort(), ['DIRECTORIES', 'SITE_ORIGIN']);
    assert.equal(env.DIRECTORIES.type, 'r2');
    assert.equal(options.triggers.crons?.length, 1);
  } else if (kind === 'image') {
    assert.equal(options.images, undefined);
    assert.deepEqual(options.d1_databases, []);
    assert.deepEqual(options.r2_buckets, []);
  } else {
    assert.equal(env.DB?.type, 'd1');
    assert.equal(env.API_STORAGE?.type, 'text');
  }
  return {
    name: options.name,
    compatibilityDate: options.compatibility_date,
    compatibilityFlags: options.compatibility_flags,
    manifest: manifest(target, main),
    env,
  };
}

export async function migrate(mf: Miniflare, apiOnly: boolean) {
  const db = await mf.getD1Database('DB');
  for (const file of readdirSync('migrations').sort()) {
    if (!file.endsWith(apiOnly ? '_pixiv.sql' : '.sql')) continue;
    const queries = unstable_splitSqlQuery(readFileSync(join('migrations', file), 'utf8'));
    await db.batch(queries.map((sql) => db.prepare(sql)));
  }
  const hasAccounts = await db
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='accounts'")
    .first('n');
  assert.equal(hasAccounts, Number(!apiOnly));
  return db;
}
