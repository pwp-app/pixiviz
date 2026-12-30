import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';

const services = ['api', 'image-proxy'];
const selected = process.argv[2];
if (selected && !services.includes(selected)) throw new Error('Unknown service');
await mkdir('dist', { recursive: true });
for (const service of selected ? [selected] : services) {
  const result = await build({
    entryPoints: ['services/' + service + '.ts'],
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    external: service === 'image-proxy' ? ['sharp'] : [],
    metafile: true,
    outfile: 'dist/' + service + '.mjs',
    loader: { '.sql': 'text', '.wasm': 'binary' },
    tsconfigRaw: { compilerOptions: { target: 'ESNext' } },
  });
  const files = Object.keys(result.metafile.inputs);
  const excluded = service === 'api' ? /^core\/image\// : /^(core\/pixiv\/|migrations\/)/;
  if (files.some((file) => excluded.test(file) || /^(node_modules|src|vendor)\//.test(file))) {
    throw new Error('Unexpected dependency: ' + files.join(', '));
  }
  await writeFile('dist/' + service + '.inputs.json', JSON.stringify(files, null, 2));
  console.log(service, Object.values(result.metafile.outputs)[0].bytes, 'bytes');
}
