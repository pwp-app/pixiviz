declare const Button: import("svelte").Component<{
    type?: string;
    size?: string;
    round?: boolean;
    anim?: boolean;
    disabled?: boolean;
    fill?: boolean;
    textShadow?: boolean;
    loading?: boolean;
    icon?: string;
    iconPosition?: string;
    loadingIcon?: string;
    class?: string;
    children?: any;
    onClick?: any;
} & Record<string, any>, {}, "">;
type Button = ReturnType<typeof Button>;
export default Button;
