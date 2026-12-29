// A top-layer popup retains inherited theme tokens and escapes scrolling panels.
// Older engines use the absolutely positioned list under the field.
export function positionListbox(popup) {
  const input = popup.parentElement?.querySelector('input');
  if (!input || typeof popup.showPopover !== 'function') return;
  popup.popover = 'manual';
  if (!popup.matches(':popover-open')) popup.showPopover();
  const place = () => {
    const rect = input.getBoundingClientRect();
    const above = rect.top;
    const below = window.innerHeight - rect.bottom;
    const flip = below < Math.min(popup.scrollHeight + 12, 264) && above > below;
    const width = Math.min(rect.width, window.innerWidth);
    popup.style.width = width + 'px';
    popup.style.left = Math.max(0, Math.min(rect.left, window.innerWidth - width)) + 'px';
    popup.style.top = flip ? 'auto' : rect.bottom + 6 + 'px';
    popup.style.bottom = flip ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
    popup.style.transformOrigin = flip ? 'bottom center' : 'top center';
    popup.style.maxHeight = Math.max(0, Math.min(264, (flip ? above : below) - 12)) + 'px';
  };
  place();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
  observer?.observe(input);
  observer?.observe(popup);
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  return () => {
    observer?.disconnect();
    window.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
  };
}

export function revealOption(popup, index) {
  if (index < 0) return;
  const option = popup?.firstElementChild?.children.item(index);
  if (!option) return;
  const offset = option.getBoundingClientRect().top - popup.getBoundingClientRect().top;
  if (offset < 0) popup.scrollTop += offset;
  else if (offset + option.offsetHeight > popup.clientHeight)
    popup.scrollTop += offset + option.offsetHeight - popup.clientHeight;
}
