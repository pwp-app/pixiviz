import { posix } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Only copy the Svelte components used in Pixiviz. No Vue/React builds,
// source maps, local paths or build-time access to ../anyui in production.
const folder = new URL('../../anyui/', import.meta.url);
const out = new URL('../vendor/anyui/', import.meta.url);
const read = (file) => readFile(new URL(file, folder), 'utf8');
async function emit(path, content) {
  const target = new URL(path, out);
  if (process.argv.includes('--check')) {
    if ((await readFile(target, 'utf8')) !== content) throw new Error('AnyUI drift: ' + path);
  } else {
    await mkdir(new URL('.', target), { recursive: true });
    await writeFile(target, content);
  }
}
const { name, version, license } = JSON.parse(await read('package.json'));
await emit(
  'package.json',
  JSON.stringify(
    {
      name,
      version: version + '-pixiviz',
      private: true,
      license,
      type: 'module',
      exports: {
        './svelte': { types: './index.d.ts', svelte: './index.js', default: './index.js' },
        './styles/index.css': './styles/index.css',
      },
      peerDependencies: { svelte: '^5.56.4', '@iconify/svelte': '^5.2.1', qrcode: '^1.5.4' },
    },
    null,
    2,
  ) + '\n',
);
await emit('LICENSE', await read('LICENSE'));
const components = ['Autocomplete', 'Button', 'QrCode', 'Select', 'Skeleton', 'Tag'];
const entry =
  components
    .map((name) => 'export { default as ' + name + " } from './components/" + name + ".svelte';")
    .join('\n') + '\n';
await emit('index.js', entry);
await emit('index.d.ts', entry);
const modules = new Set(components.map((name) => 'components/' + name + '.svelte'));
for (const stem of modules) {
  for (const suffix of [stem.endsWith('.svelte') ? '' : '.js', '.d.ts']) {
    const code = await read('dist/svelte/' + stem + suffix);
    for (const [, dependency] of code.matchAll(/from ['"](\.[^'"]+\.js)['"]/g)) {
      const path = posix.join(posix.dirname(stem), dependency.slice(0, -3));
      if (!path.startsWith('internal/')) throw new Error('Review new AnyUI dependency ' + path);
      modules.add(path);
    }
    const source = code.replace(/\/\/# sourceMappingURL=.*/, '');
    // Adapt upstream class: directives deprecated in Svelte 5.63.
    const compatible =
      stem === 'components/Skeleton.svelte' && !suffix
        ? source.replace(
            'className]} class:a-skeleton--animated={animated}',
            "className, { 'a-skeleton--animated': animated }]}",
          )
        : stem === 'components/Select.svelte' && !suffix
          ? source.replace(
              /class="a-select-dropdown__item"([^>]+?)\s+class:a-select-dropdown__item--selected=\{selection\.selected\.has\(item.value\)\}\s+class:a-select-dropdown__item--active=\{active === index\}/,
              "class={['a-select-dropdown__item', { 'a-select-dropdown__item--selected': selection.selected.has(item.value), 'a-select-dropdown__item--active': active === index }]}$1",
            )
          : source;
    await emit(stem + suffix, compatible);
  }
}
const types = await read('dist/svelte/types.d.ts');
await emit(
  'types.d.ts',
  types.match(/^export type QrCodeErrorCorrectionLevel = .+$/m)[0] +
    '\n' +
    types.match(/^export interface ASelectItem \{[^}]+\}\s*export type ASelectItems = .+$/m)[0] +
    '\n',
);
const styles = [
  'theme',
  'components/input',
  ...components.map((name) => 'components/' + name[0].toLowerCase() + name.slice(1)),
];
await emit(
  'styles/index.css',
  (await Promise.all(styles.map((style) => read('styles/' + style + '.css')))).join('\n'),
);
