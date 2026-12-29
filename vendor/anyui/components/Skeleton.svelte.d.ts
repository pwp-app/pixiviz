import type { HTMLAttributes } from 'svelte/elements';
type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
    shape?: 'line' | 'circle' | 'block';
    animated?: boolean;
};
declare const Skeleton: import("svelte").Component<Props, {}, "">;
type Skeleton = ReturnType<typeof Skeleton>;
export default Skeleton;
