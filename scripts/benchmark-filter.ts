import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { install, filtered } from '../core/safety/filter';

// A repeatable microbenchmark on synthetic metadata. It measures the whole
// TypeScript/Wasm call including normalization and the UTF-8 copy. It does not
// model network requests, production traffic or the accuracy of a classifier.
const lists = ['legacy', 'review', 'block', 'konsheng'];
const terms = lists.flatMap((list) =>
  readFileSync('moderation/lexicon/' + list + '.txt', 'utf8')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('#')),
);
const fold = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(
      /[\s\u0000-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u00a0\u00ad\u00b7\u0300-\u036f\u061c\u180e\u2000-\u206f\u25a0-\u25ff\u3000-\u303f\u30fb\ufe00-\ufe0f\ufeff\u{e0000}-\u{e01ef}]/gu,
      '',
    );
const needles = [...new Set(terms.map(fold))];
function sequential(value: string) {
  const text = fold(value);
  return needles.some((word) => text.includes(word));
}
const bytes = Uint8Array.from(readFileSync('core/safety/filter.wasm'));
install(new WebAssembly.Module(bytes));
const titles = [
  '暮色が残る湖畔と猫',
  '風景イラスト',
  '水彩',
  'blue sky',
  '夜の東京',
  '想记录十年里每一次看到的云。',
  '朝焼け',
  '原创背景',
  'R－18',
  '春の訪れ',
];
const fixture = Array.from(
  { length: 200 },
  (_, i) => titles[i % titles.length] + (i % 5 === 0 ? ' 今天走到海边。 A quiet sunset. '.repeat(5) : '') + i,
);
for (const text of [...terms, ...fixture]) assert.equal(filtered(text), sequential(text));
const repeats = 200;
function time(check: (s: string) => boolean) {
  let matches = 0;
  const start = performance.now();
  for (let n = 0; n < repeats; n++) for (const text of fixture) if (check(text)) matches++;
  return { ms: performance.now() - start, matches };
}
time(filtered);
time(sequential);
const samples = { wasm: [] as number[], sequential: [] as number[] };
for (let i = 0; i < 7; i++) {
  const order = i % 2 ? [filtered, sequential] : [sequential, filtered];
  const runs = order.map((check) => time(check));
  assert.equal(runs[0].matches, runs[1].matches);
  samples.wasm.push(runs[order.indexOf(filtered)].ms);
  samples.sequential.push(runs[order.indexOf(sequential)].ms);
}
const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];
const rust = median(samples.wasm),
  js = median(samples.sequential);
console.log({
  node: process.version,
  arch: process.arch,
  terms: needles.length,
  wasmBytes: bytes.length,
  fields: repeats * fixture.length,
  samples: samples.wasm.length,
  wasmMedianMs: +rust.toFixed(1),
  sequentialMedianMs: +js.toFixed(1),
  speedup: +(js / rust).toFixed(2),
});
