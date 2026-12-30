interface Engine {
  memory: WebAssembly.Memory;
  input(): number;
  check(length: number): number;
}

const encoder = new TextEncoder();
let engine: Engine | undefined;
let buffer: Uint8Array<ArrayBuffer>;

export function install(module: WebAssembly.Module) {
  const instance = new WebAssembly.Instance(module);
  engine = instance.exports as unknown as Engine;
  buffer = new Uint8Array(engine.memory.buffer, engine.input(), 65536);
}
export const ready = () => !!engine;

export const REVIEW = 1;
export const BLOCK = 2;
export const LEGACY = 4;

// Use the same limits for deep links, autocomplete and both search APIs.
// Never truncate input into a different search or split a surrogate pair.
export function searchTerm(input: string) {
  if (input.length > 100 || /[\p{Cc}\p{Cs}\p{Bidi_Control}\uFFFD]/u.test(input)) return '';
  const word = input.trim().normalize('NFC');
  const visible = word.replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim();
  return !visible || visible === '.' || visible === '..' ? '' : word;
}

export function classify(value: string) {
  if (!value) return 0;
  if (!engine) throw new Error('moderation_unavailable');
  if (value.length > 65536) return BLOCK;
  const normalized = value
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFKC')
    .toLowerCase();
  const { read, written } = encoder.encodeInto(normalized, buffer);
  if (read !== normalized.length) return BLOCK;
  return engine.check(written);
}

export function filtered(value: string) {
  return classify(value) !== 0;
}
