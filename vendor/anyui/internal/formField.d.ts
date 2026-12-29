import type { Readable } from 'svelte/store';
import type { FieldLabels } from './fieldAttrs.js';
interface FormItem extends FieldLabels {
    clearSignalStore: Readable<number>;
    notifyChange(): void;
    notifyBlur(): void;
}
export declare function useFormField(clear: () => void): FormItem | undefined;
export {};
