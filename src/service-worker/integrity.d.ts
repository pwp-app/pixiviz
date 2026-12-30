declare module 'virtual:pixiviz-integrity' {
  const integrity: Record<string, [length: number, sha256: string]>;
  export default integrity;
}
