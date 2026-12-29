import { getContext, onDestroy } from 'svelte';
export function useFormField(clear) {
    const form = getContext('anyui-form-item');
    let previous;
    const unsubscribe = form?.clearSignalStore.subscribe((signal) => {
        if (previous !== undefined && signal > previous)
            clear();
        previous = signal;
    });
    onDestroy(() => unsubscribe?.());
    return form;
}
