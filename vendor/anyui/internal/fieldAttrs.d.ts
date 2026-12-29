export interface FieldLabels {
  labelId?: string;
  errorId?: string;
}
export function fieldAttrs(item: FieldLabels | undefined, attrs: object, description?: string): {
  id?: string;
  'data-a-field'?: string;
  'aria-labelledby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
  'aria-describedby'?: string;
};
export function connectFieldLabel(
  label: HTMLLabelElement | null | undefined,
  id: string,
  explicitTarget?: string,
): (() => void) | undefined;
export function focusField(event: { currentTarget: EventTarget | null; defaultPrevented: boolean }): void;
export function leftField(event: { currentTarget: EventTarget | null; relatedTarget: EventTarget | null }): boolean;
