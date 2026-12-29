import { install, ready } from '#core/safety/filter.ts';
import filterUrl from '#core/safety/filter.wasm?url';

let pending: Promise<void> | undefined;

export function prepareFilter(request: typeof fetch = fetch) {
  if (ready()) return Promise.resolve();
  // The server installs a precompiled module from the Worker entry point.
  // The browser verifies the same rules before accepting imports or API data.
  return (pending ??= (async () => {
    const response = await request(filterUrl, { credentials: 'omit', mode: 'same-origin' });
    if (!response.ok) throw new Error('moderation_unavailable');
    install(await WebAssembly.compile(await response.arrayBuffer()));
  })().finally(() => {
    pending = undefined;
  }));
}
