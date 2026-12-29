import binary from '../core/safety/filter.wasm';
import { install } from '../core/safety/filter';

// esbuild's binary loader embeds the same bytes in each self-contained CLI.
install(new WebAssembly.Module(binary as unknown as Uint8Array<ArrayBuffer>));
