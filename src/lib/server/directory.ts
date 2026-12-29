import { configured } from './email';
import { origins } from '#jindan';
import { publicDirectory, type Boot } from '#lib/directory.ts';
import { bindings } from './bindings';

type Row = { revision: number; payload: string; ends_at: number | null };

export async function getBoot(): Promise<Boot> {
  const endpoints = ['/jdc'];
  try {
    const urls = origins(
      (bindings.JINDAN_MIRRORS || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    );
    endpoints.push(...urls.slice(0, 7).map((url) => url + '/jdc'));
  } catch {
    console.warn('Invalid JINDAN_MIRRORS');
  }
  let directory = publicDirectory({}, 0);
  try {
    if (bindings.PUBLIC_DIRECTORY) directory = publicDirectory(JSON.parse(bindings.PUBLIC_DIRECTORY), 0);
  } catch {
    console.warn('Invalid PUBLIC_DIRECTORY');
  }
  try {
    const row = await bindings.DB?.prepare(
      'SELECT revision,payload,ends_at FROM site_config WHERE starts_at<=unixepoch() ' +
        'AND (ends_at IS NULL OR ends_at>unixepoch()) ORDER BY revision DESC LIMIT 1',
    )
      .bind()
      .first<Row>();
    if (row)
      directory = publicDirectory(
        JSON.parse(row.payload),
        row.revision,
        row.ends_at ? row.ends_at * 1000 : undefined,
      );
  } catch {
    /* The public site is still usable on a first boot or a D1 outage. */
  }
  if (bindings.SEARCH_DISABLED === '1') directory.settings.search = false;
  return { directory, endpoints, mail: configured(bindings) };
}
