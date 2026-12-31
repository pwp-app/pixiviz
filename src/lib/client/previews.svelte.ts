import { onDestroy } from 'svelte';

// Native lazy loading can fetch several screens at once. Observe cards as a
// group, and keep revealed thumbnails and avatars ready when scrolling back.
export function nearbyPreviews(margin = 600) {
  const visible = $state<Record<number, boolean>>({});
  let observer: IntersectionObserver | undefined;
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    observer?.disconnect();
    observer = undefined;
  });
  function revealNearby(card: HTMLElement) {
    if (!window.IntersectionObserver) {
      visible[Number(card.dataset.preview)] = true;
      return;
    }
    const shared = (observer ??= new IntersectionObserver(
      (entries, current) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          visible[Number((target as HTMLElement).dataset.preview)] = true;
          current.unobserve(target);
        }
      },
      { rootMargin: margin + 'px 0px' },
    ));
    shared.observe(card);
    return () => {
      if (!destroyed) shared.unobserve(card);
    };
  }
  return { visible, revealNearby };
}
