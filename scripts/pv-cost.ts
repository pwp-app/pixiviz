// Estimate a 30-day marginal bill from aggregate counters only. Never ingest
// URLs, search terms, IPs, raw snapshots or Cloudflare account identifiers.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dailySnapshots } from '../core/pixiv/storage';
import { artworkCosts, artworks, d1USD, r2USD } from './storage-cost';

type Usage = { requests: number; cpuMs: number; rowsRead: number; rowsWritten: number };
type Account = Usage & { d1GB: number; r2GB: number; gets: number; puts: number };
type Sample = Usage & {
  pv: number;
  directApi: number;
  ssrApi: number;
  detailRequests: number;
  feedRequests: number;
  relatedRequests: number;
  deniedDetails: number;
  otherSnapshots: number;
  // Reviewed, nonempty public pages remaining in one matched sample window.
  pages: number;
  appearances: number;
  ids: number;
  details: number;
  promotions: number;
  directIds: number;
  feeds: number;
};

export type Projection = {
  pv: number;
  other: Account;
  sample: Sample;
  // Planning assumption for fresh, eligible artwork pages. A cache hit on
  // another node can still fill a Worker cache without a new model call.
  pagesPerDay?: number;
  r2Rate?: number;
};

const round = (n: number) => Number(n.toFixed(5));
const check = (n: number) => {
  if (!Number.isFinite(n) || n < 0) throw Error('Expected a non-negative counter');
};

export function projectPV({ pv, sample: s, other, pagesPerDay, r2Rate = 0.015 }: Projection) {
  for (const n of [pv, r2Rate, ...Object.values(s), ...Object.values(other)]) check(n);
  if (pagesPerDay !== undefined) check(pagesPerDay);
  if (
    !s.pv ||
    !s.pages ||
    !s.requests ||
    s.promotions > s.details ||
    s.details > s.ids ||
    s.directIds > s.ids ||
    s.ids + s.promotions > s.appearances ||
    s.feeds > s.pages
  )
    throw Error('Inconsistent PV sample');
  const scale = pv / s.pv;
  const admitted = Math.min(scale, pagesPerDay === undefined ? scale : (30 * pagesPerDay) / s.pages);
  const live = (n: number) => Math.round(n * scale);
  const stored = (n: number) => Math.round(n * admitted);
  const current = {
    requests: live(s.requests),
    cpuMs: live(s.cpuMs),
    rowsRead: live(s.rowsRead),
    rowsWritten: live(s.rowsWritten),
  };
  // Moving browser API requests through the site adds invocations. Server
  // fetches already run in the page Worker. Budget 5 ms for extra SSR work.
  const api = live(s.directApi + s.ssrApi);
  const requests = current.requests + live(s.directApi);
  const cpuMs = current.cpuMs + live((s.cpuMs / s.requests) * s.directApi + 5 * s.ssrApi);
  const pages = stored(s.pages);
  const ids = stored(s.ids);
  const snapshots = pages + live(s.otherSnapshots);
  const cards = Math.min(ids, 16384 * 8 * 30);
  const site = {
    requests,
    cpuMs,
    rowsRead: current.rowsRead + 13 * api + 103 * snapshots + 524 * live(s.relatedRequests),
    rowsWritten: current.rowsWritten + 3 * snapshots + 6 * (cards + live(s.deniedDetails)),
  };
  function bill(u: Usage, gb: number) {
    return (
      5 +
      (Math.max(0, other.requests + u.requests - 10e6) * 0.3) / 1e6 +
      (Math.max(0, other.cpuMs + u.cpuMs - 30e6) * 0.02) / 1e6 +
      d1USD(other.rowsRead + u.rowsRead, other.rowsWritten + u.rowsWritten, other.d1GB + gb) +
      r2USD(other.gets, other.puts, other.r2GB, r2Rate)
    );
  }
  const base = bill({ requests: 0, cpuMs: 0, rowsRead: 0, rowsWritten: 0 }, 0);
  // Reserve 0.4 GB for the bounded D1 snapshot, card and feed pools.
  const cacheGB = pv ? 0.4 : 0;
  const front = bill(site, cacheGB);
  const archive = artworkCosts({
    ...artworks,
    ids,
    'new-ids': ids,
    'detail-share': ids ? stored(s.details) / ids : 0,
    'staged-new': ids - stored(s.directIds),
    promotions: stored(s.promotions),
    checks: stored(s.appearances - s.ids - s.promotions),
    'feed-writes': stored(s.feeds),
    // Stress cold reads independently of admission. Allow a second detail
    // lookup on stale fallback, and four packs per feed.
    reads: live(2 * s.detailRequests + 4 * s.feedRequests),
    'shared-reads': other.rowsRead + site.rowsRead,
    'shared-writes': other.rowsWritten + site.rowsWritten,
    'shared-gb': other.d1GB + cacheGB,
    'shared-r2-gb': other.r2GB,
    'r2-rate': r2Rate,
    'shared-gets': other.gets,
    'shared-puts': other.puts,
  }).R2_grouped_with_D1;
  if (archive.min_days_at_default_limits > 30 || snapshots > 30 * dailySnapshots.d1)
    throw Error('Exceeds default monthly capacity. Model smaller daily cohorts.');
  const total = front + archive.total_USD;
  const now = bill(current, cacheGB);
  return {
    pv,
    reviewedPages: pages,
    ids,
    requests,
    cpuMs,
    cards,
    snapshots,
    siteRowsWritten: site.rowsWritten + archive.D1_rows_written,
    siteRowsRead: site.rowsRead + archive.D1_rows_read,
    archive,
    otherUSD: round(base),
    currentSiteUSD: round(now - base),
    siteUSD: round(total - base),
    changeUSD: round(total - now),
    accountUSD: round(total),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const inputs: Projection[] = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(JSON.stringify(inputs.map(projectPV), null, 2));
}
