<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  let {
    id,
    label,
    anchor,
    width = 360,
    align = 'end',
    close,
    children,
  }: {
    id: string;
    label: string;
    anchor: HTMLElement;
    width?: number;
    align?: 'center' | 'end';
    close: () => void;
    children: Snippet;
  } = $props();
  let panel: HTMLDivElement;

  onMount(() => {
    const events = new AbortController();
    const { signal } = events;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const edge = anchor.closest('header.wrap')?.getBoundingClientRect() || rect;
      const size = Math.min(innerWidth - 24, width);
      const left = align === 'center' ? rect.left + (rect.width - size) / 2 : rect.right - size;
      const above = edge.top - 20;
      const below = innerHeight - edge.bottom - 20;
      const flip = below < Math.min(innerHeight * 0.68, 440) && above > below;
      const height = Math.max(0, Math.min(flip ? above : below, innerHeight * 0.7));
      panel.style.width = size + 'px';
      panel.style.maxHeight = height + 'px';
      panel.style.left = Math.max(12, Math.min(left, innerWidth - size - 12)) + 'px';
      panel.style.top = flip ? 'auto' : edge.bottom + 8 + 'px';
      panel.style.bottom = flip ? innerHeight - edge.top + 8 + 'px' : 'auto';
      if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) close();
    };
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(panel) && !path.includes(anchor)) close();
    };
    panel.showPopover?.();
    place();
    (panel.querySelector<HTMLElement>('[data-initial]') || panel).focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside, { capture: true, signal });
    document.addEventListener('focusin', outside, { signal });
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        close();
        anchor.focus({ preventScroll: true });
      },
      { signal },
    );
    window.addEventListener('scroll', place, { capture: true, signal });
    window.addEventListener('resize', place, { signal });
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    return () => {
      events.abort();
      observer.disconnect();
    };
  });
</script>

<div bind:this={panel} {id} class="flyout" role="dialog" aria-label={label} tabindex="-1" popover="manual">
  {@render children()}
</div>

<style>
  .flyout {
    position: fixed;
    z-index: 65;
    inset: auto;
    margin: 0;
    padding: 0;
    max-width: calc(100vw - 24px);
    overflow: auto;
    overscroll-behavior: contain;
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--text);
    box-shadow: var(--float-shadow);
    border-radius: 20px;
    font-size: 14px;
    text-align: left;
    outline: none;
    animation: appear 0.14s var(--a-ease-soft) both;
  }
</style>
