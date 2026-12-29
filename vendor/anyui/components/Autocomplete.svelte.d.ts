import type { HTMLInputAttributes } from 'svelte/elements';
type Props = Omit<HTMLInputAttributes, 'value' | 'type'> & {
    modelValue?: string;
    options?: readonly string[];
    fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<readonly string[]>;
    minLength?: number;
    suggestionsLabel?: string;
    loadingText?: string;
    emptyText?: string;
    errorText?: string;
    onUpdateModelValue?: (value: string) => void;
    onChange?: (value: string) => void;
    onSelect?: (value: string) => void;
    onBlur?: (event: FocusEvent) => void;
};
declare const Autocomplete: import("svelte").Component<Props, {}, "modelValue">;
type Autocomplete = ReturnType<typeof Autocomplete>;
export default Autocomplete;
