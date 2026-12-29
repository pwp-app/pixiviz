// Keep the Cloudflare build independent of neighboring repositories.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const check = process.argv.includes('--check');
const target = new URL('../vendor/jindan/', import.meta.url);
await mkdir(target, { recursive: true });
for (const file of ['src/runtime.ts', 'LICENSE']) {
  const source = new URL('../../jindan/' + file, import.meta.url);
  const destination = new URL(file.split('/').pop(), target);
  const content = (await readFile(source, 'utf8')).replace(/[ \t]+$/gm, '');
  if (check) {
    if ((await readFile(destination, 'utf8')) !== content) throw new Error('JinDan drift: ' + file);
  } else await writeFile(destination, content);
}
