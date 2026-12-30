import { artworkLimits } from '../core/pixiv/artworks';
import { dailySnapshots } from '../core/pixiv/storage';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

// Cloudflare Workers Paid, one account, one month. See docs/storage.md.
// The recommendation index, auth and counters use D1 in both scenarios.
export const example = {
  gets: 30_000_000,
  puts: 3_000_000,
  'reads-per-get': 3,
  'reads-per-put': 4,
  'writes-per-put': 1,
  'd1-gb': 0.25,
  'r2-gb': 3,
  'shared-reads': 600_000_000,
  'shared-writes': 12_000_000,
  'shared-gb': 0.1,
  'r2-rate': 0.015,
};
export type Usage = typeof example;

const over = (amount: number, included: number) => Math.max(0, amount - included);
const rounded = (value: number) => Number(value.toFixed(5));
export const d1USD = (reads: number, writes: number, gb: number) =>
  (over(reads, 25_000_000_000) * 0.001) / 1_000_000 +
  over(writes, 50_000_000) / 1_000_000 +
  over(gb, 5) * 0.75;
export const r2USD = (gets: number, puts: number, gb: number, rate: number) =>
  Math.ceil(over(puts, 1_000_000) / 1_000_000) * 4.5 +
  Math.ceil(over(gets, 10_000_000) / 1_000_000) * 0.36 +
  Math.ceil(over(gb, 10)) * rate;
function validate(usage: Record<string, number>) {
  for (const [name, n] of Object.entries(usage)) {
    if (!Number.isFinite(n) || n < 0) throw new Error('Invalid --' + name);
  }
}

export function costs(usage: Usage) {
  validate(usage);
  const d1 = (extraReads: number, extraWrites: number, extraGB: number) =>
    d1USD(
      usage['shared-reads'] + extraReads,
      usage['shared-writes'] + extraWrites,
      usage['shared-gb'] + extraGB,
    );
  const reads = usage.gets * usage['reads-per-get'] + usage.puts * usage['reads-per-put'];
  const writes = usage.puts * usage['writes-per-put'];
  const monthlyD1 = d1(reads, writes, usage['d1-gb']);
  const shared = d1(0, 0, 0);
  const monthlyR2 = shared + r2USD(usage.gets, usage.puts, usage['r2-gb'], usage['r2-rate']);
  const fits = usage['shared-gb'] + usage['d1-gb'] <= 10;
  return {
    D1_USD: rounded(monthlyD1),
    R2_plus_shared_D1_USD: rounded(monthlyR2),
    shared_D1_USD: rounded(shared),
    single_D1_fits: fits,
    choice: !fits ? 'split-or-r2' : monthlyD1 <= monthlyR2 ? 'd1' : 'r2',
  };
}

// Monthly traffic *reaching Workers*, after browser/offline hits and any direct
// Docker traffic. Use --gets/--puts instead when billed counts are available.
export const traffic = {
  api: 30_000_000,
  images: 100_000_000,
  'other-requests': 0,
  'image-detail-checks': 0,
  'edge-hit': 0.9,
  'image-hit': 0.9,
  'snapshot-miss': 0.25,
  'catalog-lookups': 100_000,
  'cards-per-fill': 10,
  withdrawals: 150_000,
  syncs: 1_000_000,
  accounts: 10_000,
  'library-kib': 64,
  'other-reads': 10_000_000,
  'other-writes': 1_000_000,
  'other-gb': 0.1,
  'r2-gb': 3,
  'r2-rate': 0.015,
  'daily-d1': dailySnapshots.d1,
  'daily-r2': dailySnapshots.r2,
  'cpu-ms': 3,
  days: 30,
};

export function forecast(t: typeof traffic) {
  validate(t);
  for (const ratio of ['edge-hit', 'image-hit', 'snapshot-miss'] as const)
    if (t[ratio] > 1) throw new Error('Invalid --' + ratio);
  if (!Number.isInteger(t.days) || t.days < 1 || t.days > 31) throw new Error('Invalid --days');

  const requests = t.api + t.images + t['other-requests'];
  const requestUSD = (Math.max(0, requests - 10_000_000) * 0.3) / 1e6;
  const cpuUSD = (Math.max(0, requests * t['cpu-ms'] - 30_000_000) * 0.02) / 1e6;
  const lookups = t.api + t['image-detail-checks'];
  const gets = Math.round(lookups * (1 - t['edge-hit']));
  const fills = Math.round(gets * t['snapshot-miss']);
  const libraryGB = (t.accounts * t['library-kib'] * 1024) / 1e9;
  function project(kind: 'd1' | 'r2') {
    const d1 = kind === 'd1';
    const puts = Math.min(fills, t.days * (d1 ? t['daily-d1'] : t['daily-r2']));
    // Stable policy and slot population. Include the base row, two potential
    // byline index operations and three topic writes. Revocations are extra.
    const cards = Math.min(puts * t['cards-per-fill'], 16384 * 8 * t.days);
    const catalogWrites = cards * 6;
    const sharedWrites = t['other-writes'] + t.syncs + t.withdrawals * 6 + catalogWrites + puts;
    // Site/withdrawal lookups still happen on hits. The averages are a
    // planning scenario, not guaranteed scan counts. See docs/storage.md.
    const sharedReads =
      t['other-reads'] +
      8 * lookups +
      2 * t.images +
      524 * t['catalog-lookups'] +
      fills +
      puts * (t['cards-per-fill'] ? 95 : 0);
    const sharedGB = t['other-gb'] + libraryGB + (t['cards-per-fill'] ? 0.1 : 0);
    const usage = {
      ...example,
      gets,
      puts,
      'shared-reads': sharedReads,
      'shared-writes': sharedWrites,
      'shared-gb': sharedGB,
      'reads-per-get': 5,
      'reads-per-put': 7,
      'writes-per-put': 2,
      'd1-gb': 0.3,
      'r2-gb': t['r2-gb'],
      'r2-rate': t['r2-rate'],
    };
    const result = costs(usage);
    const storage = d1 ? result.D1_USD : result.R2_plus_shared_D1_USD;
    const dbGB = sharedGB + (d1 ? usage['d1-gb'] : 0);
    return {
      snapshot_writes: puts,
      skipped_fills: fills - puts,
      D1_catalog_writes: catalogWrites,
      D1_rows_written: sharedWrites + (d1 ? puts * usage['writes-per-put'] : 0),
      D1_rows_read: sharedReads + (d1 ? gets * usage['reads-per-get'] + puts * usage['reads-per-put'] : 0),
      D1_GB: rounded(dbGB),
      single_D1_fits: dbGB <= 10,
      R2_class_B: d1 ? 0 : gets,
      storage_USD: storage,
      total_USD: rounded(5 + requestUSD + cpuUSD + storage),
    };
  }
  return {
    workers_requests: requests,
    workers_base_USD: 5,
    workers_requests_USD: rounded(requestUSD),
    workers_cpu_USD: rounded(cpuUSD),
    preview_origin_requests: Math.round(t.images * (1 - t['image-hit'])),
    snapshot_reads: gets,
    library_GB: rounded(libraryGB),
    D1: project('d1'),
    R2_plus_D1: project('r2'),
  };
}

// Durable, deduplicated artwork metadata. Separate from the expiring API cache.
// One current record per ID. See docs/storage.md for measurements and padding.
export const artworks = {
  ids: 10_000_000,
  'detail-share': 0.1,
  'new-ids': 0,
  promotions: 0,
  updates: 0,
  reads: 0,
  checks: 0,
  'size-multiplier': 1,
  'batch-size': 25,
  'staged-new': 0,
  'staged-batch-size': 100,
  'feed-writes': 0,
  refreshes: 0,
  'obsolete-gb': 0,
  'shared-reads': 0,
  'shared-writes': 0,
  'shared-gb': 0,
  'shared-r2-gb': 0,
  'shared-gets': 0,
  'shared-puts': 0,
  'r2-rate': 0.0185,
};

export function artworkCosts(t: typeof artworks) {
  validate(t);
  for (const key of [
    'ids',
    'new-ids',
    'promotions',
    'updates',
    'reads',
    'checks',
    'batch-size',
    'staged-batch-size',
    'staged-new',
    'feed-writes',
    'refreshes',
  ] as const)
    if (!Number.isSafeInteger(t[key])) throw new Error('Invalid --' + key);
  if (
    t['detail-share'] > 1 ||
    !t['size-multiplier'] ||
    !t['batch-size'] ||
    t['batch-size'] > 100 ||
    !t['staged-batch-size'] ||
    t['staged-batch-size'] > 100 ||
    t['staged-new'] > t['new-ids']
  )
    throw new Error('Invalid share, size multiplier or batch size');
  const details = Math.round(t.ids * t['detail-share']);
  if (t['new-ids'] > t.ids || t.promotions > details)
    throw new Error('More additions or promotions than retained IDs');
  const writes = t['new-ids'] + t.promotions + t.updates;
  const rows = t.reads + t.checks;
  const gb = (list: number, detail: number) =>
    (((t.ids - details) * list + details * detail) * t['size-multiplier']) / 1e9;
  // Subtract the existing bill, including any previously paid partial R2 unit.
  const d1 = (reads: number, writes: number, storage: number) =>
    d1USD(t['shared-reads'] + reads, t['shared-writes'] + writes, t['shared-gb'] + storage) -
    d1USD(t['shared-reads'], t['shared-writes'], t['shared-gb']);
  const r2 = (gets: number, puts: number, storage: number) =>
    r2USD(t['shared-gets'] + gets, t['shared-puts'] + puts, t['shared-r2-gb'] + storage, t['r2-rate']) -
    r2USD(t['shared-gets'], t['shared-puts'], t['shared-r2-gb'], t['r2-rate']);
  function plan(d1GB: number, r2GB: number, dbReads: number, dbWrites: number, gets: number, puts: number) {
    const storage = d1(0, 0, d1GB) + r2(0, 0, r2GB);
    const readFee = d1(dbReads, 0, 0) + r2(gets, 0, 0);
    const writeFee = d1(0, dbWrites, 0) + r2(0, puts, 0);
    return {
      D1_GB: rounded(d1GB),
      R2_GB: rounded(r2GB),
      min_dedicated_D1_databases: Math.ceil(d1GB / 10),
      fits_shared_D1: d1GB + t['shared-gb'] <= 10,
      D1_rows_read: dbReads,
      D1_rows_written: dbWrites,
      R2_class_A: puts,
      R2_class_B: gets,
      storage_USD: rounded(storage),
      reads_USD: rounded(readFee),
      writes_USD: rounded(writeFee),
      total_USD: rounded(storage + readFee + writeFee),
    };
  }
  // Measured locally using D1 result metadata, see scripts/measure-archive.ts.
  // List packs incur seven fixed writes in addition to one locator per ID.
  // Model small arrivals as independent requests (one reservation each).
  const stagedNew = t['batch-size'] < 16 ? t['new-ids'] : t['staged-new'];
  const direct = t['new-ids'] - stagedNew;
  const replacements = t.promotions + t.updates;
  const staged = stagedNew + replacements;
  const directPacks = Math.ceil(direct / t['batch-size']);
  const queuedPacks = Math.ceil(staged / t['staged-batch-size']);
  const puts = directPacks + queuedPacks;
  const groupWrites =
    direct +
    4 * stagedNew +
    5 * replacements +
    7 * puts +
    Math.ceil(replacements / t['batch-size']) +
    t['feed-writes'] +
    2 * t.refreshes;
  const groupReads = Math.ceil(
    18 * direct +
      14 * directPacks +
      85.61 * stagedNew +
      88.61 * replacements +
      13.16 * t.checks +
      8 * t.reads +
      19 * t.refreshes,
  );
  return {
    list_only_ids: t.ids - details,
    detail_ids: details,
    monthly_mutations: writes,
    D1: plan(gb(1024, 1280), 0, rows, writes, 0, 0),
    R2: plan(0, gb(768, 1024), 0, 0, rows, writes),
    R2_grouped_with_D1: {
      ...plan((t.ids * 80) / 1e9, gb(384, 512) + t['obsolete-gb'], groupReads, groupWrites, t.reads, puts),
      staged_arrivals: staged,
      inbox_insert_delete_rows: 2 * staged,
      min_days_at_default_limits: Math.max(
        Math.ceil((writes + t.refreshes) / artworkLimits.daily),
        Math.ceil(puts / artworkLimits.puts),
      ),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const model = process.argv.includes('--traffic');
  const catalog = process.argv.includes('--artworks');
  if (model && catalog) throw new Error('Choose one model');
  const options = Object.fromEntries(
    Object.entries(catalog ? artworks : model ? traffic : example).map(([name, amount]) => [
      name,
      { type: 'string' as const, default: String(amount) },
    ]),
  );
  const { values } = parseArgs({
    options: { ...options, traffic: { type: 'boolean' }, artworks: { type: 'boolean' } },
  });
  delete values.traffic;
  delete values.artworks;
  const monthly = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Number(value)]));
  const estimate = catalog
    ? artworkCosts(monthly as typeof artworks)
    : model
      ? forecast(monthly as typeof traffic)
      : costs(monthly as Usage);
  console.log(JSON.stringify({ plan: 'Workers Paid', monthly, estimate }, null, 2));
}
