// Keep focus on the combobox. The active option is independent of the
// committed selection until Enter, Space or a pointer click.
export function selectKeydown(event, active, count, selected, move, commit, removeLast) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Tab') {
    move(-1);
    return;
  }
  if (event.key === 'Escape') {
    if (active < 0) return;
    event.preventDefault();
    event.stopPropagation();
    move(-1);
    return;
  }
  if (event.key === 'Backspace' && removeLast) {
    event.preventDefault();
    removeLast();
    return;
  }
  if (!count) return;
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      const down = event.key === 'ArrowDown';
      const initial = selected >= 0 ? selected : down ? 0 : count - 1;
      move(active < 0 ? initial : (active + (down ? 1 : -1) + count) % count);
      break;
    }
    case 'Home':
      move(0);
      break;
    case 'End':
      move(count - 1);
      break;
    case ' ':
    case 'Enter':
      if (!event.repeat) {
        if (active < 0) move(Math.max(0, selected));
        else commit(active);
      }
      break;
    default:
      return;
  }
  event.preventDefault();
}

export function selectState(items, value, multiple) {
  const values = multiple && Array.isArray(value) ? value : [value];
  const selected = new Set(multiple && !Array.isArray(value) ? [] : values);
  const chosen = items.filter(item => selected.has(item.value));
  return {
    selected,
    chosen,
    first: items.findIndex(item => selected.has(item.value)),
    text: multiple ? '' : chosen[0]?.text ?? '',
    toggle(key) {
      if (!multiple) return key;
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return [...next];
    },
  };
}
