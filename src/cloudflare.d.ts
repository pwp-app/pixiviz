declare module 'cloudflare:workers' {
  export function waitUntil(promise: Promise<unknown>): void;
  export const env: Cloudflare.Env;
}
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
