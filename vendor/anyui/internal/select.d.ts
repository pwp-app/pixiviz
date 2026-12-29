type Value = string | number;
type Item = { text: string; value: Value };
export function selectState(items: readonly Item[], value: Value | Value[] | null | undefined, multiple: boolean): {
  selected: Set<Value>;
  chosen: Item[];
  first: number;
  text: string;
  toggle(key: Value): Value | Value[];
};
export function selectKeydown(
  event: KeyboardEvent,
  active: number,
  count: number,
  selected: number,
  move: (index: number) => void,
  commit: (index: number) => void,
  removeLast?: () => void,
): void;
