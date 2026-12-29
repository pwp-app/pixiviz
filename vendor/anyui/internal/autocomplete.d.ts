export interface Suggestions {
  open: boolean;
  items: readonly string[];
  active: number;
  status: 'idle' | 'ready' | 'loading' | 'empty' | 'error';
}
interface Config {
  options?: readonly string[];
  fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<readonly string[]>;
  disabled?: boolean;
  readonly?: boolean;
  minLength?: number;
}
export const closedSuggestions: Suggestions;
export function createSuggestions(publish: (next: Suggestions) => void): {
  search(query: string, config: Config, refresh?: boolean): void;
  close(): void;
  keydown(
    event:
      | KeyboardEvent
      | {
          key: string;
          keyCode: number;
          isComposing?: boolean;
          currentTarget: HTMLInputElement;
          preventDefault(): void;
          stopPropagation(): void;
        },
    config: Config,
    select: (value: string) => void,
  ): void;
  composition(active: boolean): void;
};
