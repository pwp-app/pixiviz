// Local workerd only. Exercise real SQL and R2 with synthetic artwork
// metadata. Count D1 rows, including indexes, trigger effects and deletes.
import { Miniflare } from 'miniflare';
import { saveArtworks } from '../core/pixiv/artworks';
import { parseQuery } from '../core/pixiv/query';
import type { Database } from '../core/pixiv/token';
import { art } from '../tests/fixtures';
import { migrate } from '../tests/workers/runtime';

const mf = new Miniflare({
  cf: false,
  enableDevRegistry: false,
  workers: [
    {
      config: {
        name: 'meter',
        compatibilityDate: '2026-12-17',
        manifest: {
          mainModule: 'meter.js',
          modules: {
            'meter.js': {
              type: 'esm',
              contents: Buffer.from('export default {fetch(){return new Response()}}'),
            },
          },
        },
        env: { DB: { type: 'd1', name: 'local-meter' }, ARTWORKS: { type: 'r2', name: 'local-packs' } },
      },
    },
  ],
});
try {
  const db = await migrate(mf, true);
  const ARTWORKS = await mf.getR2Bucket('ARTWORKS');
  let reads = 0;
  let writes = 0;
  const DB: Database = {
    prepare(sql) {
      return {
        bind(...args) {
          async function execute<T>() {
            const ret = await db
              .prepare(sql)
              .bind(...args)
              .all<T>();
            reads += ret.meta.rows_read;
            writes += ret.meta.rows_written;
            return ret;
          }
          return {
            run: execute,
            all: execute,
            first: async <T>() => (await execute<T>()).results[0] ?? null,
          };
        },
      };
    },
  };
  const report: Record<string, { reads: number; writes: number }> = {};
  function record(label: string) {
    report[label] = { reads, writes };
    reads = writes = 0;
  }
  const saveList = async (start: number, n: number) =>
    saveArtworks({ DB, ARTWORKS }, parseQuery(new URL('https://gallery.test/v1/illust/rank')), 'A', {
      illusts: Array.from({ length: n }, (_, i) => art(start + i)),
      has_more: true,
    });
  const saveDetail = async (id: number) =>
    saveArtworks(
      { DB, ARTWORKS },
      parseQuery(new URL('https://gallery.test/v1/illust/detail?id=' + id)),
      'A',
      { illust: art(id) },
    );
  for (let i = 0; i < 4; i++) await saveList(1000 + i * 25, 25);
  record('4 x 25 new list IDs, one ranking slot');
  for (let i = 0; i < 4; i++) await saveList(1000 + i * 25, 25);
  record('4 x 25 duplicate IDs');
  for (let i = 0; i < 100; i++) await saveDetail(1000 + i);
  record('100 promotions');
  for (let i = 0; i < 100; i++) await saveDetail(2000 + i);
  record('100 new singletons');
  for (let i = 0; i < 10; i++) await saveList(3000 + i * 10, 10);
  record('10 x 10 new list IDs');
  console.table(report);
} finally {
  await mf.dispose();
}
