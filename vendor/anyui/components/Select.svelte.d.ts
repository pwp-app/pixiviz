import type { ASelectItems } from '../types';
declare const Select: import("svelte").Component<{
    items?: ASelectItems;
    modelValue?: string | number | (string | number)[] | null;
    width?: string | number;
    size?: string;
    round?: boolean;
    placeholder?: string;
    disabled?: boolean;
    multiple?: boolean;
    expandIcon?: string;
    class?: string;
    onUpdateModelValue?: any;
    onChange?: any;
    onBlur?: any;
} & Record<string, any>, {}, "modelValue">;
type Select = ReturnType<typeof Select>;
export default Select;
