<script lang="ts">
  import { onMount } from 'svelte';
  import Top from '@lucide/svelte/icons/arrow-up-to-line';

  let { hasTabBar }: { hasTabBar: boolean } = $props();
  let origin: HTMLSpanElement;
  let button = $state<HTMLButtonElement>();
  let visible = $state(false);

  function focusContent() {
    document.getElementById('content')?.focus({ preventScroll: true });
  }

  function returnToTop() {
    focusContent();
    window.scrollTo({
      top: 0,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  onMount(() => {
    // Observe the document, including scroll restoration on Back. Avoid
    // updating the root layout on every pixel of an infinite feed.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && button && document.activeElement === button) focusContent();
      visible = !entry.isIntersecting;
    });
    observer.observe(origin);
    return () => observer.disconnect();
  });
</script>

<span class="origin" bind:this={origin} aria-hidden="true"></span>
{#if visible}
  <button
    type="button"
    bind:this={button}
    class={['top', { raised: hasTabBar }]}
    aria-label="回到顶部"
    title="回到顶部"
    onclick={returnToTop}
  >
    <Top size={21} strokeWidth={2} />
  </button>
{/if}

<style>
  .origin {
    position: absolute;
    top: 0;
    left: 0;
    width: 1px;
    height: 1px;
    pointer-events: none;
  }
  .top {
    position: fixed;
    z-index: 15;
    right: max(18px, env(safe-area-inset-right, 0px));
    bottom: calc(22px + var(--safe));
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    background: var(--surface);
    box-shadow: var(--float-shadow);
    animation: appear 0.18s ease-out;
  }
  @media (hover: hover) {
    .top:hover {
      color: var(--accent);
      transform: translateY(-2px);
    }
  }
  .top:active {
    transform: scale(0.96);
  }
  @media (pointer: coarse) {
    .top {
      width: 48px;
      height: 48px;
    }
  }
  @media (max-width: 680px) {
    .raised {
      bottom: calc(96px + var(--safe));
    }
  }
</style>
