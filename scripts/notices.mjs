import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const read = (path) =>
  readFileSync(path, 'utf8')
    .replaceAll('\r\n', '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
const entries = new Map([
  ['Pixiviz', read('LICENSE')],
  ['JinDan (directory client)', read('vendor/jindan/LICENSE')],
  ['AnyUI (Svelte component subset)', read('vendor/anyui/LICENSE')],
  ['Sensitive-lexicon (curated terms)', read('moderation/lexicon/konsheng.LICENSE')],
]);
const dependencies = Object.keys(JSON.parse(read('package.json')).dependencies);
for (const name of [...dependencies, '@sveltejs/kit', 'svelte', 'tldts-core', 'dijkstrajs'].sort()) {
  if (name === '@any-design/anyui') continue;
  const path = 'node_modules/' + name + '/';
  const file = readdirSync(path).find((file) => /^licen[sc]e(?:\.(?:md|txt))?$/i.test(file));
  if (!file) throw new Error('Missing license file for ' + name);
  entries.set(name, read(path + file));
}
const target = 'static/notices.txt';
const contents = Array.from(entries, ([name, text]) => '=== ' + name + ' ===\n\n' + text + '\n').join('\n');
if (process.argv.includes('--check')) {
  if (read(target) !== contents.trim()) throw new Error('Refresh notices with npm run notices');
} else writeFileSync(target, contents);
