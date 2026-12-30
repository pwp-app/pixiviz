import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Artwork, Payload, Users, UserPreview } from '../contracts';
import { Failure } from '../http';
import { hasRating, risky } from '../safety/metadata';
import { remember } from '../safety/media';
import type { Database } from './token';
import { artwork } from './normalize';

const capacity = 16384;
const bucketCount = 8192;
const bucketSize = 24;
const lifetime = 86400;
// Leave room for a concurrent in-flight fetch. Never reuse a snapshot after
// a withdrawal disappears from the database.
export const withdrawalLifetime = lifetime + 300;
const now = () => Math.floor(Date.now() / 1000);
const slot = (id: number) => id % capacity;
const normalize = (tag: string) => tag.normalize('NFKC').toLowerCase().trim();
const broad = /^(?:オリジナル|original|創作|原创|イラスト|插画|illustration|男の子|女の子|.*\d+users入り)$/i;
const labels = (work: Artwork) =>
  [...new Set(work.tags.map((t) => normalize(t.name)))].filter((t) => t && !broad.test(t));
const topic = (key: string) =>
  (createHash('sha256').update(key).digest().readUInt32LE(0) % bucketCount) * bucketSize;
function topics(work: Artwork, limit: number) {
  return [
    ...labels(work)
      .slice(0, limit)
      .map((label) => topic('tag/' + label)),
    topic('user/' + work.user.id),
  ];
}
export function works(data: Payload): Artwork[] {
  if (Array.isArray(data)) return [];
  if ('illusts' in data) return data.illusts;
  if ('illust' in data) return [data.illust];
  if ('user_previews' in data) return data.user_previews.flatMap((p) => p.illusts);
  return [];
}

// Index only public cards after the local filter AND any configured decision
// model. No query, account, IP, caption, original files or browsing trail.
function card(item: Artwork) {
  const { id, user, image_urls, tags } = item;
  const compact: Artwork = {
    id,
    user: { id: user.id, name: user.name, account: '', profile_image_urls: user.profile_image_urls },
    title: item.title,
    type: item.type,
    page_count: item.page_count,
    create_date: item.create_date,
    width: item.width,
    height: item.height,
    illust_ai_type: item.illust_ai_type,
    total_bookmarks: item.total_bookmarks,
    total_view: item.total_view,
    total_likes: item.total_likes,
    tags: tags.slice(0, 12).map(({ name }) => ({ name })),
    caption: '',
    image_urls: { medium: image_urls.medium, large: image_urls.large },
    meta_single_page: {},
    meta_pages: [],
    restrict: 0,
    x_restrict: 0,
    sanity_level: item.sanity_level,
  };
  const body = JSON.stringify({ ...compact, byline: normalize(user.name) });
  if (Buffer.byteLength(body) > 3072) return [];
  return [[slot(id), id, body, JSON.stringify(topics(compact, 2).map((n) => n + (id % bucketSize)))]];
}

export async function indexWorks(db: Database, policy: string, data: Payload) {
  const values = works(data)
    .filter((item) => hasRating(item) && !risky(item))
    .flatMap(card);
  if (!values.length) return;
  const time = now();
  // Do not let a stream of cold searches churn every index. During a
  // three-hour window the first approved id holds the slot. Exact-id
  // lookups never serve that card for a different work. Withdrawals still
  // take effect immediately and a policy change can replace an old row.
  await db
    .prepare(
      'INSERT INTO art_cards(slot,id,policy,checked,card,topics) ' +
        'SELECT value->>0,value->>1,?,?,value->>2,value->>3 FROM json_each(?) ' +
        'WHERE NOT EXISTS(SELECT 1 FROM art_withdrawals WHERE id=(value->>1) AND checked>=?) ' +
        'ON CONFLICT(slot) DO UPDATE SET id=excluded.id,policy=excluded.policy,checked=excluded.checked,' +
        'card=excluded.card,topics=excluded.topics WHERE art_cards.checked<=? OR art_cards.policy!=excluded.policy',
    )
    .bind(policy, time, JSON.stringify(values), time - withdrawalLifetime, time - 10800)
    .run();
}

// A later restriction invalidates earlier lists and recommendations. Retain
// only the id and time of withdrawal, never the rejected metadata itself.
export async function withdraw(db: Database | undefined, ids: number[]) {
  const unique = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0);
  unique.forEach((id) => remember(id, false));
  if (!db || !unique.length) return;
  const time = now();
  await db
    .prepare(
      'INSERT INTO art_withdrawals(id,checked) SELECT value,? FROM json_each(?) WHERE true ' +
        'ON CONFLICT(id) DO UPDATE SET checked=excluded.checked WHERE art_withdrawals.checked<?',
    )
    .bind(time, JSON.stringify(unique), time - 300)
    .run();
  await db
    .prepare(
      'DELETE FROM art_withdrawals WHERE id IN (SELECT id FROM art_withdrawals WHERE checked<? LIMIT 250)',
    )
    .bind(time - withdrawalLifetime)
    .run();
}

export async function excludeWithdrawn(db: Database, data: Payload, subject?: number) {
  const ids = works(data).map((item) => item.id);
  if (subject) ids.push(subject);
  if (!ids.length) return;
  const { results } = await db
    .prepare('SELECT id FROM art_withdrawals WHERE id IN (SELECT value FROM json_each(?)) AND checked>=?')
    .bind(JSON.stringify(ids), now() - withdrawalLifetime)
    .all<{ id: number }>();
  const removed = new Set(results.map((r) => r.id));
  if (!removed.size || Array.isArray(data)) return;
  const keep = (work: Artwork) => !removed.has(work.id);
  if ((subject && removed.has(subject)) || ('illust' in data && !keep(data.illust)))
    throw new Failure(403, 'filtered');
  if ('illusts' in data) data.illusts = data.illusts.filter(keep);
  if ('user_previews' in data)
    for (const preview of data.user_previews) preview.illusts = preview.illusts.filter(keep);
}

function rankCandidates(
  seed: Artwork,
  candidates: readonly Artwork[],
  limit: number,
  validate?: (item: Artwork) => Artwork | undefined,
) {
  const seen = new Set([seed.id]);
  const tags = new Set(labels(seed));
  const scores = [];
  const frequency = new Map<string, number>();
  for (const work of candidates)
    for (const tag of labels(work)) frequency.set(tag, (frequency.get(tag) || 0) + 1);
  for (const work of candidates) {
    if (seen.has(work.id) || !hasRating(work) || risky(work)) continue;
    seen.add(work.id);
    const shared = labels(work).filter((tag) => tags.has(tag));
    const same = work.user.id === seed.user.id;
    if (!shared.length && !same) continue;
    const affinity = shared.reduce(
      (sum, tag) => sum + 1 + Math.log((1 + candidates.length) / (1 + frequency.get(tag)!)),
      0,
    );
    const shape = Math.min(1, Math.abs(Math.log(seed.width / seed.height / (work.width / work.height))));
    const score = affinity + (same ? 1.4 : 0) + (work.type === seed.type ? 0.4 : 0) + 0.3 * (1 - shape);
    scores.push({ work, score });
  }
  scores.sort((a, b) => b.score - a.score || b.work.id - a.work.id);
  const counts = new Map<number, number>();
  const chosen: Artwork[] = [];
  for (const { work } of scores) {
    const count = counts.get(work.user.id) || 0;
    if (count >= 2) continue;
    const clean = validate ? validate(work) : work;
    if (!clean) continue;
    counts.set(clean.user.id, count + 1);
    chosen.push(clean);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

export function similar(seed: Artwork, candidates: Artwork[], limit = 24) {
  return rankCandidates(seed, candidates, limit);
}

function parseCardCandidate(row: { card: string; id: number }): Artwork | undefined {
  try {
    const raw = JSON.parse(row.card) as Artwork;
    if (
      raw &&
      typeof raw === 'object' &&
      raw.id === row.id &&
      raw.width > 0 &&
      raw.height > 0 &&
      raw.user &&
      typeof raw.user.id === 'number' &&
      Array.isArray(raw.tags)
    ) {
      return raw;
    }
  } catch {
    /* invalid rows are omitted */
  }
}

function decode(row: { card: string; id: number }) {
  try {
    const item = artwork(JSON.parse(row.card));
    if (item?.id === row.id) return item;
  } catch {
    /* invalid or old rows are omitted */
  }
}

function verifyCandidate(candidate: Artwork) {
  try {
    const item = artwork(candidate);
    if (item?.id === candidate.id) return item;
  } catch {
    /* invalid or old rows are omitted */
  }
}

// Recover the original order even when the corresponding full versions
// are spread across more packs than the R2 read budget permits.
export async function recentCards(db: Database, policy: string, ids: number[]) {
  const time = now();
  const { results } = await db
    .prepare(
      'SELECT id,card FROM art_cards WHERE slot IN (SELECT value%16384 FROM json_each(?)) ' +
        'AND policy=? AND checked BETWEEN ? AND ? AND card IS NOT NULL',
    )
    .bind(JSON.stringify(ids), policy, time - lifetime, time)
    .all<{ id: number; card: string }>();
  const wanted = new Set(ids);
  return results
    .filter((row) => wanted.has(row.id))
    .map(decode)
    .filter((item): item is Artwork => !!item);
}

// Only used during an outage with no usable ranking. Sample a bounded
// number of primary-key slots. Do not sort or scan the entire catalog.
export async function popular(db: Database, policy: string) {
  const time = now();
  const { results } = await db
    .prepare('SELECT id,card,policy,checked FROM art_cards ORDER BY slot DESC LIMIT 128')
    .bind()
    .all<{ card: string; id: number; policy: string; checked: number }>();
  const score = (item: Artwork) =>
    (item.total_bookmarks || 0) * 5 + (item.total_likes || 0) * 2 + (item.total_view || 0) / 100;
  const candidates = results
    .filter((row) => row.policy === policy && row.checked <= time && row.checked > time - lifetime)
    .map(parseCardCandidate)
    .filter((item): item is Artwork => item?.type === 'illust')
    .sort((a, b) => score(b) - score(a) || b.id - a.id);
  const chosen: Artwork[] = [];
  for (const candidate of candidates) {
    const clean = verifyCandidate(candidate);
    if (clean?.type === 'illust') {
      chosen.push(clean);
      if (chosen.length >= 30) break;
    }
  }
  return chosen;
}

export async function recommend(db: Database, policy: string, id: number) {
  const time = now();
  const source = await db
    .prepare(
      'SELECT id,card FROM art_cards WHERE slot=? AND id=? AND policy=? AND card IS NOT NULL AND checked BETWEEN ? AND ?',
    )
    .bind(slot(id), id, policy, time - lifetime, time)
    .first<{ card: string; id: number }>();
  const seed = source && decode(source);
  if (!seed) return [];
  const slots = topics(seed, 8).flatMap((start) => Array.from({ length: bucketSize }, (_, i) => start + i));
  // Both sides of the lookup use INTEGER PRIMARY KEY. No scan per request.
  const { results } = await db
    .prepare(
      'SELECT DISTINCT c.id,c.card FROM art_topics t CROSS JOIN art_cards c ' +
        'WHERE t.slot IN (SELECT value FROM json_each(?)) AND c.slot=t.id%16384 AND c.id=t.id AND c.id!=? ' +
        'AND c.policy=? AND c.checked BETWEEN ? AND ? AND c.card IS NOT NULL',
    )
    .bind(JSON.stringify(slots), id, policy, time - lifetime, time)
    .all<{ card: string; id: number }>();
  return rankCandidates(
    seed,
    results.map(parseCardCandidate).filter((work): work is Artwork => !!work),
    24,
    verifyCandidate,
  );
}

// Guest Pixiv sessions can open profiles by ID, but cannot reliably perform
// a name search. Only the approved, recent catalogue participates here.
export async function searchArtists(
  db: Database,
  policy: string,
  word: string,
  page: number,
): Promise<Users> {
  const term = normalize(word);
  const time = now();
  const expression = "coalesce(json_extract(card,'$.byline'),lower(json_extract(card,'$.user.name')))";
  const { results } = await db
    .prepare(
      'SELECT id,card FROM art_cards INDEXED BY card_byline WHERE card IS NOT NULL ' +
        'AND ' +
        expression +
        '>=? AND ' +
        expression +
        '<? AND policy=? AND checked BETWEEN ? AND ? ' +
        'ORDER BY ' +
        expression +
        ',slot LIMIT 61 OFFSET ?',
    )
    .bind(term, term + String.fromCodePoint(0x10ffff), policy, time - lifetime, time, (page - 1) * 60)
    .all<{ id: number; card: string }>();
  const artists = new Map<number, UserPreview>();
  for (const row of results.slice(0, 60)) {
    const item = decode(row);
    if (!item || !normalize(item.user.name).startsWith(term)) continue;
    const current = artists.get(item.user.id);
    if (!current) artists.set(item.user.id, { user: item.user, illusts: [item] });
    else if (current.illusts.length < 3) current.illusts.push(item);
  }
  return { user_previews: [...artists.values()], has_more: results.length > 60, local_only: true };
}
