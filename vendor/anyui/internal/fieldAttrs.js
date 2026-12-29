// Preserve explicit input attributes and combine help text with validation feedback.
export function fieldAttrs(item, attrs, description) {
  const describedBy = [attrs['aria-describedby'], description, item?.errorId].filter(Boolean).join(' ');
  return {
    id: attrs.id,
    'data-a-field': item?.labelId,
    'aria-labelledby': attrs['aria-labelledby'] ?? (attrs['aria-label'] ? undefined : item?.labelId),
    'aria-invalid': attrs['aria-invalid'] ?? (item?.errorId ? true : undefined),
    'aria-describedby': describedBy || undefined,
  };
}

function firstField(label) {
  const controls = label.nextElementSibling?.querySelectorAll('[data-a-field]') ?? [];
  return Array.from(controls).find(node => node.dataset.aField === label.id);
}

// Only a single control can own the native label target. During SSR every
// control already has its accessible name, without sharing an input ID.
export function connectFieldLabel(label, id, explicitTarget) {
  if (!label || explicitTarget) return;
  let generated;
  const release = () => {
    if (generated?.id === id) generated.removeAttribute('id');
    generated = undefined;
  };
  const sync = () => {
    const target = firstField(label);
    if (generated !== target) release();
    if (!target?.matches('input, textarea, select')) {
      label.removeAttribute('for');
      return;
    }
    if (!target.id) {
      target.id = id;
      generated = target;
    }
    label.htmlFor = target.id;
  };
  sync();
  const observer = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(sync);
  if (label.nextElementSibling) {
    observer?.observe(label.nextElementSibling, {
      childList: true, subtree: true, attributeFilter: ['id', 'data-a-field'],
    });
  }
  return () => {
    observer?.disconnect();
    release();
  };
}

// A native label only targets labelable elements. Composite controls need
// focus on the checked option (or the first available keyboard stop).
export function focusField(event) {
  const label = event.currentTarget;
  if (!label || label.control || event.defaultPrevented) return;
  const target = label.htmlFor ? label.ownerDocument.getElementById(label.htmlFor) : firstField(label);
  const control = target?.matches('[tabindex="0"]') ? target : target?.querySelector('[tabindex="0"]');
  control?.focus();
}

export function leftField(event) {
  return !event.currentTarget?.contains(event.relatedTarget);
}
