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

export function costs(usage: Usage) {
  for (const [name, n] of Object.entries(usage)) {
    if (!Number.isFinite(n) || n < 0) throw new Error('Invalid --' + name);
  }
  const over = (amount: number, included: number) => Math.max(0, amount - included);
  const d1 = (extraReads: number, extraWrites: number, extraGB: number) =>
    (over(usage['shared-reads'] + extraReads, 25_000_000_000) * 0.001) / 1_000_000 +
    over(usage['shared-writes'] + extraWrites, 50_000_000) / 1_000_000 +
    over(usage['shared-gb'] + extraGB, 5) * 0.75;
  const reads = usage.gets * usage['reads-per-get'] + usage.puts * usage['reads-per-put'];
  const writes = usage.puts * usage['writes-per-put'];
  const monthlyD1 = d1(reads, writes, usage['d1-gb']);
  const shared = d1(0, 0, 0);
  const monthlyR2 =
    shared +
    Math.ceil(over(usage.puts, 1_000_000) / 1_000_000) * 4.5 +
    Math.ceil(over(usage.gets, 10_000_000) / 1_000_000) * 0.36 +
    Math.ceil(over(usage['r2-gb'], 10)) * usage['r2-rate'];
  const fits = usage['shared-gb'] + usage['d1-gb'] <= 10;
  const rounded = (value: number) => Number(value.toFixed(5));
  return {
    D1_USD: rounded(monthlyD1),
    R2_plus_shared_D1_USD: rounded(monthlyR2),
    shared_D1_USD: rounded(shared),
    single_D1_fits: fits,
    choice: !fits ? 'split-or-r2' : monthlyD1 <= monthlyR2 ? 'd1' : 'r2',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: Object.fromEntries(
      Object.entries(example).map(([name, amount]) => [name, { type: 'string', default: String(amount) }]),
    ),
  });
  const usage = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, Number(value)]),
  ) as Usage;
  console.log(JSON.stringify({ plan: 'Workers Paid', monthly: usage, estimate: costs(usage) }, null, 2));
}
