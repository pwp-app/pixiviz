import { readFile } from 'node:fs/promises';
import { publicDirectory } from '../src/lib/directory';
import { isObject } from '../core/contracts';

const [file, version, output, ...extra] = process.argv.slice(2);
const revision = Number(version);
if (
  !file ||
  !Number.isSafeInteger(revision) ||
  revision < 1 ||
  (output && output !== '--mirror') ||
  extra.length
) {
  throw new Error('Usage: npm run directory -- public.json <positive-revision> [--mirror]');
}
const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
if (!isObject(raw)) throw new Error('Expected an object');
const dir = publicDirectory(raw, revision);
const value = JSON.stringify({ sites: dir.sites, services: dir.services, settings: dir.settings });
if (Buffer.byteLength(value) > 40000) throw new Error('Public configuration too large');
if (output === '--mirror') console.log(JSON.stringify({ code: 0, data: dir }));
else
  console.log(
    'INSERT INTO site_config (revision,payload) VALUES (' +
      revision +
      ",'" +
      value.replaceAll("'", "''") +
      "');",
  );
