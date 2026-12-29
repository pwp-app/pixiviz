import { install, ready } from '#core/safety/filter.ts';
import filterData from '#core/safety/filter.wasm?url&inline';

let pending: Promise<void> | undefined;

export function prepareFilter() {
  if (ready()) return Promise.resolve();
  // Ship the exact Rust module in the client chunk. A failed second request
  // during hydration must not discard a safe SSR page or disable the vault.
  return (pending ??= (async () => {
    const encoded = filterData.split(';base64,')[1];
    if (!encoded) throw new Error('moderation_unavailable');
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    install(await WebAssembly.compile(bytes));
  })().finally(() => {
    pending = undefined;
  }));
}
