import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import { measureArtworks } from '../scripts/measure-artworks';
import { projectPV, type Projection } from '../scripts/pv-cost';
import { artworkCosts, artworks } from '../scripts/storage-cost';
import { art } from './fixtures';

test('measurement keeps the latest row per ID at the highest available detail level and emits only aggregates', () => {
  const source = art(93201);
  const detail = art(93201, { caption: 'private-marker', page_count: 2 });
  const body = (data: unknown, created: number) =>
    deflateRawSync(JSON.stringify({ data, created })).toString('hex');
  const summary = measureArtworks([
    { kind: 'list', compressed: body({ illusts: [source, source] }, 4) },
    { kind: 'detail', compressed: body({ illust: detail }, 3) },
    { kind: 'detail', compressed: body({ illust: source }, 1) },
  ]);
  assert.equal(summary.unique?.ids, 1);
  assert.equal(summary.overlap, 1);
  assert.equal(summary.unique?.multipage, 1);
  assert.equal(summary.unique?.raw_bytes, Buffer.byteLength(JSON.stringify(detail)));
  assert.deepEqual(summary.appearances, { list: 2, detail: 2 });
  assert.doesNotMatch(JSON.stringify(summary), /private-marker|93201/);
});

test('long-term artwork pricing separates retained IDs, promotions, requests and one-time bulk loads', () => {
  const {
    D1,
    R2,
    R2_grouped_with_D1: groups,
  } = artworkCosts({ ...artworks, ids: 100_000_000, 'new-ids': 100_000_000 });
  assert.equal(D1.D1_GB, 104.96);
  assert.equal(D1.min_dedicated_D1_databases, 11);
  assert.equal(D1.storage_USD, 74.97);
  assert.equal(D1.writes_USD, 50);
  assert.equal(R2.R2_GB, 79.36);
  assert.equal(R2.storage_USD, 1.295);
  assert.equal(R2.writes_USD, 445.5);
  assert.equal(groups.R2_class_A, 4_000_000);
  assert.equal(groups.writes_USD, 91.5);
  assert.equal(groups.D1_GB, 8);
  assert.equal(groups.storage_USD, 2.805);
  const delta = artworkCosts({
    ...artworks,
    ids: 100_000_000,
    'new-ids': 1_000_000,
    promotions: 100_000,
    reads: 20_000_000,
    checks: 90_000_000,
  });
  assert.equal(delta.R2.R2_GB, R2.R2_GB);
  assert.equal(delta.R2.total_USD, 41.795);
  assert.equal(delta.R2_grouped_with_D1.total_USD, 6.405);
  assert.equal(delta.R2_grouped_with_D1.R2_class_A, 41000);
  assert.equal(delta.D1.D1_rows_written, 1_100_000);
  const all = artworkCosts({ ...artworks, ids: 100_000_000, 'detail-share': 1 });
  assert.equal(all.list_only_ids, 0);
  assert.equal(all.R2.R2_GB, 102.4);
  assert.equal(all.D1.D1_GB, 128);
});

test('shared allowances and R2 rounding apply once per account and month', () => {
  const near = artworkCosts({
    ...artworks,
    ids: 1,
    'new-ids': 1,
    'shared-writes': 50_000_000,
    'shared-puts': 1_000_000,
  });
  assert.equal(near.R2.writes_USD, 4.5);
  assert.equal(
    artworkCosts({ ...artworks, ids: 1, 'new-ids': 1, 'shared-puts': 1_000_001 }).R2.writes_USD,
    0,
  );
  const busy = artworkCosts({
    ...artworks,
    ids: 1_000_000,
    'new-ids': 1_000_000,
    'shared-reads': 25_000_000_000,
    'shared-writes': 50_000_000,
    'shared-gb': 9,
    reads: 1_000_000,
  });
  assert.equal(busy.D1.writes_USD, 1);
  assert.equal(busy.D1.storage_USD, 0.7872);
  assert.equal(busy.D1.reads_USD, 0.001);
  assert.equal(busy.D1.fits_shared_D1, false);
  for (const invalid of [
    { ids: -1 },
    { 'new-ids': 1e9 },
    { 'detail-share': 1.1 },
    { 'batch-size': 0 },
    { promotions: 1e8 },
  ]) {
    assert.throws(() => artworkCosts({ ...artworks, ...invalid }));
  }
});

test('staging charges include successful deletes, locator switches and budget counters', () => {
  const plan = artworkCosts({
    ...artworks,
    'new-ids': 1_000_000,
    promotions: 100_000,
    'feed-writes': 10_000,
    'shared-writes': 50_000_000,
    'shared-reads': 25_000_000_000,
  }).R2_grouped_with_D1;
  assert.equal(plan.inbox_insert_delete_rows, 200_000);
  assert.equal(plan.D1_rows_read, 27_421_000);
  assert.equal(plan.D1_rows_written, 1_801_000);
  assert.equal(plan.total_USD, 1.82842);
  assert.equal(plan.min_days_at_default_limits, 22);
  const small = artworkCosts({ ...artworks, 'new-ids': 100, 'staged-new': 100 }).R2_grouped_with_D1;
  assert.equal(small.R2_class_A, 1);
  assert.equal(small.D1_rows_written, 407);
  assert.throws(() => artworkCosts({ ...artworks, 'staged-new': 1 }));
});

test('a matched PV window scales invocations separately from approved pages and shares account tiers', () => {
  const input: Projection = {
    pv: 100_000,
    pagesPerDay: 50,
    other: {
      requests: 10e6,
      cpuMs: 30e6,
      rowsRead: 0,
      rowsWritten: 50e6,
      d1GB: 1,
      r2GB: 0,
      gets: 0,
      puts: 0,
    },
    sample: {
      pv: 1000,
      requests: 4000,
      cpuMs: 60_000,
      rowsRead: 13000,
      rowsWritten: 450,
      directApi: 2000,
      ssrApi: 1000,
      detailRequests: 500,
      feedRequests: 800,
      relatedRequests: 250,
      deniedDetails: 10,
      otherSnapshots: 0,
      pages: 100,
      appearances: 1000,
      ids: 700,
      details: 40,
      promotions: 20,
      directIds: 500,
      feeds: 35,
    },
  };
  const p = projectPV(input);
  assert.equal(p.requests, 600_000);
  assert.equal(p.reviewedPages, 1500);
  assert.equal(p.ids, 10_500);
  assert.equal(p.archive.inbox_insert_delete_rows, 6600);
  assert.equal(p.archive.R2_class_B, 420_000);
  assert.equal(p.otherUSD, 5);
  assert.equal(p.currentSiteUSD, 0.285);
  assert.equal(p.accountUSD, 5 + p.siteUSD);
  assert.equal(projectPV({ ...input, pagesPerDay: undefined }).ids, 70_000);
  const idle = projectPV({ ...input, pv: 0, other: { ...input.other, d1GB: 6 } });
  assert.equal(idle.siteUSD, 0);
  assert.equal(idle.changeUSD, 0);
  assert.throws(() => projectPV({ ...input, sample: { ...input.sample, pv: 0 } }));
  assert.throws(() => projectPV({ ...input, pagesPerDay: -1 }));
  assert.throws(() => projectPV({ ...input, pv: 10e6, pagesPerDay: undefined }));
});
