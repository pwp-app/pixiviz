declare module 'cloudflare:workers' {
  export function waitUntil(promise: Promise<unknown>): void;
  export const env: Cloudflare.Env;
}
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
// Workers import the precompiled module, not the package's raw WASM exports.
declare module '@takumi-rs/wasm/takumi_wasm_bg.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
