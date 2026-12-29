import type { QrCodeErrorCorrectionLevel } from '../types';
declare const QrCode: import("svelte").Component<{
    value?: string;
    size?: number;
    margin?: number;
    errorCorrectionLevel?: QrCodeErrorCorrectionLevel;
    dark?: string;
    light?: string;
    bordered?: boolean;
    placeholder?: string;
    ariaLabel?: string;
    class?: string;
    onError?: any;
}, {}, "">;
type QrCode = ReturnType<typeof QrCode>;
export default QrCode;
