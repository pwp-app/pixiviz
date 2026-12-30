import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { modes, type Artwork, type Gallery, type Payload } from '../contracts';
import type { EdgeCache } from '../edge';
import { Failure } from '../http';
import { excludeWithdrawn, recentCards, similar, withdrawalLifetime } from './catalog';
import { artwork } from './normalize';
import { restorePublic } from './public';
import type { Query } from './query';
import type { Database } from './token';

export interface ArtworkBucket {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ size: number; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string[]): Promise<unknown>;
}

export interface ArtworkEnv {
  DB?: Database;
  ARTWORKS?: ArtworkBucket;
  ARTWORK_DAILY_LIMIT?: string;
  API_STORAGE?: string;
  RECOMMENDATIONS?: string;
  edge?: EdgeCache;
}

const day = 86400;
const maxBytes = 512 * 1024;
const packSize = 100;
const directMinimum = 16;
const queueSize = 256;
const maxGets = 4;
export const artworkLimits = { daily: 50000, puts: 2000 };
const now = () => Math.floor(Date.now() / 1000);
const hash = (value: string) => createHash('sha256').update(value).digest('base64url').slice(0, 22);
const path = (token: string) => 'works/v1/' + token + '.deflate';

function limit(env: ArtworkEnv) {
  const value = env.ARTWORK_DAILY_LIMIT ?? 'auto';
  if (value === 'auto') return artworkLimits.daily;
  const n = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(n) ? n : 0;
}

type Version = {
  id: number;
  policy: string;
  checked: number;
  detail: number;
  digest: string;
};
type Pending = Version & { body: string };
type Locator = Version & { body: string | null; token: string | null };

// The newest unflushed version shadows the published locator. Never read
// from R2 to test existence, compare versions or upgrade a list to a detail.
async function locate(db: Database, ids: number[], readBody = true) {
  const { results } = await db
    .prepare(
      'WITH ids AS (SELECT value AS id FROM json_each(?)) ' +
        'SELECT id,policy,checked,detail,digest,' +
        (readBody ? 'body' : 'NULL AS body') +
        ',NULL AS token FROM artwork_pending WHERE id IN (SELECT id FROM ids) ' +
        'UNION ALL SELECT i.id,i.policy,i.checked,i.detail,i.digest,NULL,p.token FROM artwork_index i ' +
        'JOIN artwork_packs p ON p.id=i.pack WHERE i.id IN (SELECT id FROM ids) ' +
        'AND NOT EXISTS(SELECT 1 FROM artwork_pending WHERE id=i.id)',
    )
    .bind(JSON.stringify(ids))
    .all<Locator>();
  return new Map(results.map((row) => [row.id, row]));
}

// Reservations include failed attempts. All isolates and hostnames share
// the same UTC day and the last caller may use the remaining part of a batch.
async function reserve(db: Database, amount: number, daily: number, queued: number) {
  const row = await db
    .prepare(
      'UPDATE artwork_state SET day=unixepoch()/86400,' +
        'queued=queued+?,next_check=iif(next_check=0 AND ?>0,unixepoch()+900,next_check),' +
        'reserved=min(?,?-iif(day=unixepoch()/86400,used,0)),' +
        'used=min(?,?+iif(day=unixepoch()/86400,used,0)),puts=iif(day=unixepoch()/86400,puts,0) ' +
        'WHERE id=1 AND (day<unixepoch()/86400 OR (day=unixepoch()/86400 AND used<?)) RETURNING reserved',
    )
    .bind(queued, queued, amount, daily, daily, amount, daily)
    .first<{ reserved: number }>();
  return row?.reserved ?? 0;
}

async function stage(
  db: Database,
  bucket: ArtworkBucket,
  policy: string,
  items: Artwork[],
  detail: number,
  daily: number,
  time: number,
) {
  const seen = await locate(
    db,
    items.map((item) => item.id),
    false,
  );
  const direct: Pending[] = [];
  let bytes = 2;
  const changed: [number, string, string][] = [];
  const unchanged: [number, string][] = [];
  for (const item of items) {
    const old = seen.get(item.id);
    const same = old?.policy === policy;
    if (
      same &&
      (old.detail > detail || (old.detail === detail && old.checked > time - (detail ? 3600 : 21600)))
    )
      continue;
    // Rank belongs to the feed, not the artwork. Ignore counter churn during
    // the cooldown. The next live visit can capture updated statistics.
    const body = JSON.stringify({ ...item, rank: undefined });
    const length = Buffer.byteLength(body);
    if (length > maxBytes / 2) continue;
    const digest = hash(body);
    if (!old && !detail && direct.length < packSize && bytes + length + 1 <= maxBytes) {
      direct.push({ id: item.id, policy, detail, checked: time, digest, body });
      bytes += length + 1;
      continue;
    }
    if (same && old.detail === detail && old.digest === digest) {
      if (old.checked <= time - day && old.token) unchanged.push([item.id, digest]);
    } else changed.push([item.id, digest, body]);
  }
  // A normal list is already a batch. Only small sets, promotions and
  // updates need a durable inbox between independent Worker invocations.
  if (direct.length < directMinimum) {
    for (const row of direct) changed.push([row.id, row.digest, row.body]);
    direct.length = 0;
  }
  const amount = direct.length + changed.length + unchanged.length;
  if (!amount) return true;
  let available = await reserve(db, amount, daily, changed.length);
  if (!available) return false;
  if (direct.length) {
    const batch = direct.slice(0, available);
    const permit = await db
      .prepare(
        'UPDATE artwork_state SET puts=puts+1 WHERE id=1 AND day=unixepoch()/86400 AND puts<? RETURNING puts',
      )
      .bind(artworkLimits.puts)
      .first();
    if (!permit) return false;
    await publish(db, bucket, batch);
    await collect(db, bucket);
    available -= batch.length;
  }
  // Repeat the version and denial checks in the write statement. A slower
  // list cannot replace a detail published by a concurrent request.
  while (available && changed.length) {
    const chunk = [];
    let bytes = 0;
    while (changed.length && chunk.length < available && bytes < maxBytes) {
      const row = changed.shift()!;
      bytes += Buffer.byteLength(row[2]);
      chunk.push(row);
    }
    await db
      .prepare(
        'WITH incoming AS (SELECT value->>0 id,value->>1 digest,value->>2 body,? policy,? detail,? checked FROM json_each(?)) ' +
          'INSERT INTO artwork_pending(id,policy,detail,checked,digest,body) ' +
          'SELECT n.id,n.policy,n.detail,n.checked,n.digest,n.body FROM incoming n ' +
          'LEFT JOIN artwork_pending a ON a.id=n.id LEFT JOIN artwork_index i ON i.id=n.id ' +
          'WHERE NOT EXISTS(SELECT 1 FROM art_withdrawals WHERE id=n.id AND checked>=?) ' +
          'AND (coalesce(a.checked,i.checked,0)<=n.checked) ' +
          "AND (coalesce(a.policy,i.policy,'')!=n.policy OR coalesce(a.detail,i.detail)<n.detail OR " +
          '(coalesce(a.detail,i.detail)=n.detail AND coalesce(a.checked,i.checked)<=? AND coalesce(a.digest,i.digest)!=n.digest)) ' +
          'LIMIT (SELECT max(0,?-count(*)) FROM artwork_pending) ' +
          'ON CONFLICT(id) DO UPDATE SET policy=excluded.policy,detail=excluded.detail,checked=excluded.checked,digest=excluded.digest,body=excluded.body',
      )
      .bind(
        policy,
        detail,
        time,
        JSON.stringify(chunk),
        time - withdrawalLifetime,
        time - (detail ? 3600 : 21600),
        queueSize,
      )
      .run();
    available -= chunk.length;
  }
  if (available && unchanged.length) {
    await db
      .prepare(
        'UPDATE artwork_index SET checked=? WHERE policy=? AND detail=? AND checked<=? ' +
          'AND (id,digest) IN (SELECT value->>0,value->>1 FROM json_each(?))',
      )
      .bind(time, policy, detail, time - day, JSON.stringify(unchanged.slice(0, available)))
      .run();
  }
  return true;
}

async function collect(db: Database, bucket: ArtworkBucket) {
  const { results } = await db
    .prepare(
      'SELECT id,token FROM artwork_packs WHERE refs=0 AND created<unixepoch()-3600 ORDER BY created LIMIT 32',
    )
    .bind()
    .all<{ id: number; token: string }>();
  if (!results.length) return;
  await bucket.delete(results.map((row) => path(row.token)));
  await db
    .prepare('DELETE FROM artwork_packs WHERE refs=0 AND id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(results.map((row) => row.id)))
    .run();
}

// Traffic-driven drain. No process-local queue or per-item timers. A failed
// upload leaves both the inbox and the last published object untouched.
async function flush(db: Database, bucket: ArtworkBucket) {
  const token = randomUUID();
  const lease = await db
    .prepare(
      'UPDATE artwork_state SET lease=unixepoch()+120,owner=?,day=unixepoch()/86400,' +
        'used=iif(day=unixepoch()/86400,used,0),puts=iif(day=unixepoch()/86400,puts+1,1) ' +
        'WHERE id=1 AND lease<unixepoch() AND (day<unixepoch()/86400 OR (day=unixepoch()/86400 AND puts<?)) ' +
        'AND (queued>=? OR next_check BETWEEN 1 AND unixepoch()) AND EXISTS(SELECT 1 FROM artwork_pending) RETURNING puts',
    )
    .bind(token, artworkLimits.puts, packSize)
    .first();
  if (!lease) return;
  const { results } = await db
    .prepare(
      'SELECT * FROM artwork_pending WHERE id IN (SELECT id FROM ' +
        '(SELECT id,sum(length(CAST(body AS BLOB))+128) OVER (ORDER BY checked,id) AS bytes FROM artwork_pending) ' +
        'WHERE bytes<=? LIMIT ?) ORDER BY checked,id',
    )
    .bind(maxBytes, packSize)
    .all<Pending>();
  if (results.length) await publish(db, bucket, results, token);
  await db
    .prepare(
      'UPDATE artwork_state SET lease=0,owner=NULL,queued=(SELECT count(*) FROM artwork_pending),' +
        'next_check=coalesce((SELECT min(checked)+900 FROM artwork_pending),0) WHERE id=1 AND owner=?',
    )
    .bind(token)
    .run();
  await collect(db, bucket);
}

async function publish(db: Database, bucket: ArtworkBucket, items: Pending[], owner?: string) {
  const token = owner ?? randomUUID();
  const pack = await db
    .prepare('INSERT INTO artwork_packs(token,created) VALUES(?,unixepoch()) RETURNING id')
    .bind(token)
    .first<{ id: number }>();
  if (!pack) throw Error('pack_allocation_failed');
  const body = '[' + items.map((row) => row.body).join(',') + ']';
  const bytes = deflateRawSync(body, { level: 3 });
  if ((await bucket.put(path(token), new Uint8Array(bytes))) === null) throw Error('pack_upload_failed');
  // Publishing the manifest switches all eligible locators atomically.
  const members = items.map((row) => [
    row.id,
    row.policy,
    row.detail,
    row.checked,
    row.digest,
    Number(!!owner),
  ]);
  await db
    .prepare(
      'UPDATE artwork_packs SET manifest=? WHERE id=? AND token=? AND created>=unixepoch()-120 ' +
        'AND (? IS NULL OR EXISTS(SELECT 1 FROM artwork_state WHERE id=1 AND owner=? AND lease>=unixepoch()))',
    )
    .bind(JSON.stringify(members), pack.id, token, owner ?? null, owner ?? null)
    .run();
}

function feed(q: Query, env: ArtworkEnv) {
  if (q.route === 'illust/rank' && !q.date) {
    return { slot: Object.keys(modes).indexOf(q.mode) * 100 + q.page, name: q.mode + '/' + q.page };
  }
  if (q.route === 'illust/related' && q.page === 1 && env.RECOMMENDATIONS !== 'off') {
    return { slot: 1000 + (Number(q.id) % 16384), name: 'related/' + q.id };
  }
}

async function saveFeed(
  db: Database,
  env: ArtworkEnv,
  q: Query,
  policy: string,
  data: Gallery,
  time: number,
) {
  const key = feed(q, env);
  if (!key || data.local_only || !data.illusts.length) return;
  const ids = data.illusts.slice(0, 100).map((item) => [item.id, item.rank || 0]);
  // A withdrawal can arrive while R2 is accepting the pack. Recheck the
  // subject and each ordered member in the same statement as the feed write.
  await db
    .prepare(
      'INSERT INTO artwork_feeds(slot,name,policy,checked,items,date) ' +
        'SELECT ?,?,?,?,json_group_array(json(j.value)),? FROM json_each(?) j ' +
        'WHERE NOT EXISTS(SELECT 1 FROM art_withdrawals WHERE id=? AND checked>=?) ' +
        'AND NOT EXISTS(SELECT 1 FROM art_withdrawals WHERE id=(j.value->>0) AND checked>=?) HAVING count(*)>0 ' +
        'ON CONFLICT(slot) DO UPDATE SET name=excluded.name,policy=excluded.policy,checked=excluded.checked,items=excluded.items,date=excluded.date ' +
        'WHERE checked<=excluded.checked AND (policy!=excluded.policy OR checked<=excluded.checked-86400 OR ' +
        '(checked<=excluded.checked-? AND (name!=excluded.name OR items!=excluded.items OR date IS NOT excluded.date)))',
    )
    .bind(
      key.slot,
      key.name,
      policy,
      time,
      data.date ?? null,
      JSON.stringify(ids),
      Number(q.id),
      time - withdrawalLifetime,
      time - withdrawalLifetime,
      q.route === 'illust/related' ? 21600 : 1800,
    )
    .run();
}

export async function saveArtworks(env: ArtworkEnv, q: Query, active: string, data: Payload) {
  const daily = limit(env);
  if (!daily || !env.DB || !env.ARTWORKS || env.API_STORAGE === 'off') return;
  if (q.word || !['illust/detail', 'illust/rank', 'illust/related', 'user/illusts'].includes(q.route)) return;
  if ('local_only' in data && data.local_only) return;
  // Project the public fields again at the durable boundary. Never serialize
  // provider extensions, decision evidence or the raw feed into a pack.
  let clean: Payload | undefined;
  try {
    clean = restorePublic(q, data);
    if (!clean) return;
    // waitUntil may run after a withdrawal. Check before spending a reservation
    // or sending bytes to R2, in addition to the atomic publication check.
    await excludeWithdrawn(env.DB, clean, q.route === 'illust/related' ? Number(q.id) : undefined);
  } catch (error) {
    if (error instanceof Failure && error.code === 'filtered') return;
    throw error;
  }
  const items = 'illusts' in clean ? clean.illusts : 'illust' in clean ? [clean.illust] : [];
  if (!items.length) return;
  const time = now();
  const policy = hash(active);
  const accepted = await stage(
    env.DB,
    env.ARTWORKS,
    policy,
    items,
    Number(q.route === 'illust/detail'),
    daily,
    time,
  );
  if (accepted && 'illusts' in clean) await saveFeed(env.DB, env, q, policy, clean, time);
  await flush(env.DB, env.ARTWORKS);
}

// Objects never change. Cache a decompressed pack, but authorize each ID
// from the current D1 locator on every lookup, including edge hits.
async function readPack(bucket: ArtworkBucket, token: string, edge: EdgeCache) {
  const key = path(token);
  const hit = await edge?.get(key);
  let json = hit ? await hit.text() : '';
  if (!json) {
    const object = await bucket.get(key);
    if (!object || object.size > maxBytes + 1024) return [];
    json = inflateRawSync(new Uint8Array(await object.arrayBuffer()), { maxOutputLength: maxBytes }).toString(
      'utf8',
    );
  }
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data) || data.length > packSize) return [];
  if (!hit) edge?.put(key, json, 3600);
  return data as Artwork[];
}

async function load(env: ArtworkEnv, rows: Locator[], seedId?: number) {
  const found = new Map<number, Artwork>();
  const groups = new Map<string, Map<number, Locator>>();
  const accept = (row: Locator, value: unknown) => {
    try {
      if (hash(JSON.stringify(value)) !== row.digest) return;
      const work = artwork(value);
      if (work?.id === row.id) found.set(row.id, work);
    } catch {
      /* one damaged record cannot poison the feed */
    }
  };
  for (const row of rows) {
    if (row.body) {
      try {
        accept(row, JSON.parse(row.body));
      } catch {
        /* damaged inbox record */
      }
    } else if (row.token) {
      if (!groups.has(row.token)) groups.set(row.token, new Map());
      groups.get(row.token)!.set(row.id, row);
    }
  }
  // Prefer the packs covering the most IDs. Preserve feed order afterwards.
  const weight = (group: Map<number, Locator>) =>
    group.size + (seedId && group.has(seedId) ? packSize + 1 : 0);
  const selected = [...groups].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, maxGets);
  await Promise.all(
    selected.map(async ([token, group]) => {
      const records = await readPack(env.ARTWORKS!, token, env.edge).catch(() => []);
      for (const item of records) {
        const row = group.get(item?.id);
        if (row) accept(row, item);
      }
    }),
  );
  return found;
}

export async function archivedDetail(env: ArtworkEnv, active: string, id: number, maxAge: number) {
  if (!env.DB || !env.ARTWORKS || env.API_STORAGE === 'off') return;
  const row = (await locate(env.DB, [id])).get(id);
  if (!row?.detail || row.policy !== hash(active) || row.checked > now() || row.checked <= now() - maxAge)
    return;
  const item = (await load(env, [row])).get(id);
  if (item) return { data: { illust: item }, source: 'archive', created: row.checked * 1000 };
}

export async function archivedFeed(env: ArtworkEnv, active: string, q: Query): Promise<Gallery | undefined> {
  if (!env.DB || !env.ARTWORKS || env.API_STORAGE === 'off') return;
  const key = feed(q, env);
  if (!key) return;
  const policy = hash(active);
  const time = now();
  const since = time - 7 * day;
  const lookup = env.DB.prepare(
    'SELECT items,date FROM artwork_feeds WHERE slot=? AND name=? AND policy=? AND checked BETWEEN ? AND ?',
  );
  const read = (slot: number, name: string) =>
    lookup.bind(slot, name, policy, since, time).first<{ items: string; date: string | null }>();
  let feedRow = await read(key.slot, key.name);
  // If the exact recommendation slot was evicted, use the archived daily
  // candidates and the actual seed. Never substitute an unrelated ranking.
  const derive = !feedRow && q.route === 'illust/related';
  if (derive) feedRow = await read(1, 'day/1');
  if (!feedRow) return;
  const order = new Map<number, number>(JSON.parse(feedRow.items).slice(0, 100));
  const seedId = Number(q.id);
  order.delete(seedId);
  const ids = derive ? [seedId, ...order.keys()] : [...order.keys()];
  const rows = await locate(env.DB, ids);
  const eligible = ids
    .map((id) => rows.get(id))
    .filter(
      (row): row is Locator => !!row && row.policy === policy && row.checked >= since && row.checked <= time,
    );
  if (derive && eligible[0]?.id !== seedId) return;
  const found = await load(env, eligible, derive ? seedId : undefined);
  if (env.RECOMMENDATIONS !== 'off' && found.size < ids.length) {
    const missing = ids.filter((id) => !found.has(id));
    const cards = await recentCards(env.DB, active, missing).catch(() => []);
    for (const card of cards) found.set(card.id, card);
  }
  if (derive) {
    const seed = found.get(seedId);
    if (!seed) return;
    found.delete(seedId);
    const illusts = similar(seed, [...found.values()]);
    if (illusts.length) return { illusts, has_more: false, local_only: true };
    return;
  }
  const illusts: Artwork[] = [];
  for (const [id, rank] of order) {
    const item = found.get(id);
    if (item) illusts.push(q.route === 'illust/rank' && rank ? { ...item, rank } : item);
  }
  if (illusts.length) return { illusts, date: feedRow.date ?? undefined, has_more: false, local_only: true };
}
