declare const Tag: import("svelte").Component<{
    round?: boolean;
    size?: string;
    color?: string;
    bgColor?: string;
    class?: string;
    children?: any;
}, {}, "">;
type Tag = ReturnType<typeof Tag>;
export default Tag;
