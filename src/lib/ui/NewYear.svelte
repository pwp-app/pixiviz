<script lang="ts">
  import { context } from '#lib/client/site.svelte.ts';

  const app = context();
  const startsAt = Date.parse('2026-12-31T00:00:00+08:00');
  const endsAt = Date.parse('2027-01-04T00:00:00+08:00');
  let ended = $state(false);
  const visible = $derived(!ended && app.now >= startsAt && app.now < endsAt);

  // The site clock updates on resume and once a minute. End at midnight even between ticks.
  $effect(() => {
    if (!visible) return;
    const timer = setTimeout(() => (ended = true), endsAt - Date.now());
    return () => clearTimeout(timer);
  });
</script>

{#if visible}
  <svg class="year" viewBox="0 0 56 32" aria-hidden="true">
    <title>2027</title>
    <g
      transform="rotate(-6 28 16) skewX(-9)"
      stroke="var(--accent)"
      stroke-width="3.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      fill="none"
    >
      <path d="M5 12C6 6 16 6 14 13C13 16 8 18 5 22L14 22" />
      <ellipse cx="23.5" cy="15.5" rx="5" ry="7.5" />
      <path d="M33 12C34 6 44 6 42 13C41 16 36 18 33 22L42 22M47 8H56Q50 15 49 22" />
    </g>
    <path fill="#f4a534" d="M5 31Q24 23 47 24Q52 24 51 27Q27 26 5 31" />
    <path fill="var(--rose)" d="M52 22Q52 26 56 26Q52 26 52 30Q52 26 48 26Q52 26 52 22" />
  </svg>
  <svg class="firework" viewBox="-15 -15 30 30" aria-hidden="true">
    <g fill="none" stroke-linecap="round" stroke-width="2.2">
      <path stroke="#f4a534" d="M0-6V-12M5-3L11-6M5 3L10 6M0 6V10M-5-3L-11-6" />
      <path stroke="var(--rose)" d="M-3-5L-4.5-8M4-6L6-9M8 0H13M4 6L6 9M-7 0H-9" />
    </g>
    <path fill="#f4a534" d="M0-4Q0 0 4 0Q0 0 0 4Q0 0-4 0Q0 0 0-4" />
    <circle cx="10" cy="-10" r="1.3" fill="var(--rose)" />
    <circle cx="-9" cy="-11" r="1.3" fill="#f4a534" />
  </svg>
{/if}

<style>
  svg {
    pointer-events: none;
  }
  .year {
    width: 52px;
    margin-right: 4px;
  }
  .firework {
    position: absolute;
    width: 27px;
    top: -10px;
    right: -14px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .firework {
      animation: burst 0.6s cubic-bezier(0.2, 0.8, 0.3, 1.35) both;
    }
  }
  @keyframes burst {
    from {
      opacity: 0;
      transform: scale(0.15);
    }
  }
  @media (max-width: 680px) {
    .year {
      width: 42px;
    }
    .firework {
      width: 22px;
      top: -8px;
      right: -11px;
    }
  }
  @media (max-width: 374px), (681px <= width <= 780px), (941px <= width <= 1010px) {
    .year {
      display: none;
    }
  }
  @media (max-width: 424px) {
    :global(.bar:has(.notice)) .year {
      display: none;
    }
  }
</style>
