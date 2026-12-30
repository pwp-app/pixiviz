// Read only reviewed public gallery/detail snapshots. No accounts, queries,
// search results, binary images or raw payloads in the report or on disk.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Artwork } from '../core/contracts';

type Row = { kind: 'list' | 'detail'; compressed: string };
const sql = `SELECT CASE WHEN digest LIKE 'public/v3/illust/detail/%' THEN 'detail' ELSE 'list' END AS kind,
  hex(body) AS compressed FROM api_snapshots
  WHERE (digest LIKE 'public/v3/illust/detail/%' OR digest LIKE 'public/v3/illust/rank/%'
   OR digest LIKE 'public/v3/illust/related/%' OR digest LIKE 'public/v3/user/illusts/%')
   AND length(body)<=131072 ORDER BY (slot * 4051) % 12353 LIMIT 128`;

function sample(local?: string, remote?: string): Row[] {
  if (local && !remote) {
    const db = new DatabaseSync(local, { readOnly: true });
    try {
      return db.prepare(sql).all() as Row[];
    } finally {
      db.close();
    }
  }
  if (!local && remote && /^[a-zA-Z0-9_-]+$/.test(remote)) {
    const result = execFileSync(
      process.execPath,
      [
        resolve('node_modules/wrangler/bin/wrangler.js'),
        'd1',
        'execute',
        remote,
        '--remote',
        '--json',
        '--command',
        sql,
      ],
      {
        encoding: 'utf8',
        maxBuffer: 40 * 1024 * 1024,
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      },
    );
    return JSON.parse(result)[0].results;
  }
  throw new Error('Choose --local <SQLite file> or --remote <D1 database>');
}

const compress = (json: string) => deflateRawSync(json, { level: 3 });
const mean = (a: number[]) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);

// Hold payloads and key widths constant while measuring SQLite page occupancy.
// A single rowid primary key, no secondary indexes, one 32-byte policy digest.
function sqliteBytes(bodies: Buffer[], stride: number) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'PRAGMA page_size=4096; CREATE TABLE works(id INTEGER PRIMARY KEY, detail INTEGER, checked INTEGER, policy BLOB, body BLOB);',
    );
    const statement = db.prepare('INSERT INTO works VALUES (?,1,1800000000,zeroblob(32),?)');
    const count = 8192;
    db.exec('BEGIN');
    for (let i = 0; i < count; i++)
      statement.run(100000000 + ((i * stride) % count), bodies[i % bodies.length]);
    db.exec('COMMIT');
    return Math.ceil((Number(db.prepare('PRAGMA page_count').get()!.page_count) * 4096) / count);
  } finally {
    db.close();
  }
}

function measure(works: Artwork[]) {
  if (!works.length) return null;
  const json = works.map((item) => JSON.stringify(item));
  const compressed = json.map(compress);
  const sizes = compressed.map((body) => body.length).sort((a, b) => a - b);
  let packed = 0;
  for (let i = 0; i < works.length; i += 100)
    packed += compress(JSON.stringify(works.slice(i, i + 100))).length;
  return {
    ids: works.length,
    multipage: works.filter((item) => item.page_count > 1).length,
    raw_bytes: mean(json.map((text) => Buffer.byteLength(text))),
    deflate_bytes: mean(sizes),
    p95_bytes: sizes[Math.ceil(0.95 * works.length) - 1],
    max_bytes: sizes.at(-1),
    grouped_bytes: Math.round(packed / works.length),
    sqlite_ordered_bytes: sqliteBytes(compressed, 1),
    sqlite_scattered_bytes: sqliteBytes(compressed, 7919),
  };
}

export function measureArtworks(rows: Row[]) {
  const maps = { list: new Map<number, Artwork>(), detail: new Map<number, Artwork>() };
  const appearances = { list: 0, detail: 0 };
  const snapshots = rows
    .map(({ kind, compressed }) => ({
      kind,
      entry: JSON.parse(
        inflateRawSync(Buffer.from(compressed, 'hex'), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8'),
      ),
    }))
    .sort((a, b) => a.entry.created - b.entry.created);
  for (const { kind, entry } of snapshots) {
    const items: Artwork[] = kind === 'detail' ? [entry.data.illust] : entry.data.illusts;
    for (const item of items) {
      if (!Number.isSafeInteger(item.id) || item.id <= 0) throw new Error('Invalid public work');
      maps[kind].set(item.id, item);
      appearances[kind]++;
    }
  }
  // Promote to a detail when the user opens it. A later list cannot downgrade it.
  const union = new Map([...maps.list, ...maps.detail]);
  return {
    snapshots: rows.length,
    appearances,
    overlap: maps.list.size + maps.detail.size - union.size,
    list: measure([...maps.list.values()]),
    detail: measure([...maps.detail.values()]),
    unique: measure([...union.values()]),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { local: { type: 'string' }, remote: { type: 'string' } } });
  try {
    console.log(JSON.stringify(measureArtworks(sample(values.local, values.remote)), null, 2));
  } catch {
    // Errors from subprocesses and JSON parsers can include the raw data.
    console.error(
      'Unable to measure snapshots. Check --local <SQLite file> or --remote <D1 database>, migrations and permissions.',
    );
    process.exitCode = 1;
  }
}
