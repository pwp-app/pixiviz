<script lang="ts">
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { untrack } from 'svelte';
  import { proxyPaths } from '#core/images.ts';
  import { context } from '#lib/client/site.svelte.ts';
  import Picture from './Picture.svelte';
  import type { featured } from '#lib/featured.ts';
  let { items }: { items: ReturnType<typeof featured> } = $props();
  const app = context();
  let unavailable = $state<number[]>([]);
  let slides = $derived(items.filter((item) => !unavailable.includes(item.id) && !app.isBlocked(item.id)));
  let index = $state(0);
  let activeIndex = $derived(slides.length ? index % slides.length : 0);
  let slide = $derived(slides[activeIndex]);
  let loadedSlide = $state(0);
  let hdEnabled = $state(false);
  let hdFailed = $state.raw<string[]>([]);
  let start = 0;

  $effect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    hdEnabled = !connection?.saveData && window.innerWidth * (window.devicePixelRatio || 1) > 1200;
  });

  // Wait for the 1200px LCP cover to finish painting before fetching the
  // multi-megabyte original so it never competes for initial bandwidth.
  let hdPath = $derived.by(() => {
    if (!hdEnabled || !slide?.original || loadedSlide !== slide.id) return '';
    const origins = untrack(() => app.files);
    return proxyPaths(slide.original, origins).find((candidate) => !hdFailed.includes(candidate)) ?? '';
  });

  $effect(() => {
    void slide?.id;
    hdFailed = [];
  });

  function observeHd(img: HTMLImageElement, path: string) {
    const onError = () => {
      if (!hdFailed.includes(path)) hdFailed = [...hdFailed, path];
    };
    img.addEventListener('error', onError);
    if (img.complete && !img.naturalWidth) onError();
    return () => img.removeEventListener('error', onError);
  }

  function step(direction: number) {
    if (!slides.length) return;
    index = (activeIndex + direction + slides.length) % slides.length;
  }
</script>

{#if slide}
  <section
    aria-label="精选插画"
    aria-roledescription="轮播"
    ontouchstart={(event) => (start = event.touches[0].clientX)}
    ontouchend={(event) => {
      const distance = event.changedTouches[0].clientX - start;
      if (Math.abs(distance) > 50) step(Math.sign(-distance));
    }}
  >
    {#key slide.id}
      <a class="art" href={'/pic/' + slide.id} aria-label={'查看 ' + slide.title}>
        <Picture
          src={slide.src}
          fallback={slide.thumbnail}
          blurhash={slide.blurhash}
          position="center 48%"
          onload={() => (loadedSlide = slide.id)}
          onfail={() => {
            unavailable.push(slide.id);
            index = 0;
          }}
          priority
          alt={slide.title}
        />
        {#if hdPath}
          {#key hdPath}
            {const currentHd = $derived(hdPath)}
            <img
              class="hd fade"
              src={currentHd}
              alt=""
              aria-hidden="true"
              decoding="async"
              fetchpriority="low"
              referrerpolicy="no-referrer"
              {@attach (img) => observeHd(img, currentHd)}
            />
          {/key}
        {/if}
      </a>
      <div class="info" aria-live="polite">
        <div class="label">精选作品</div>
        <h1 class={{ long: slide.title.length > 12 }}>
          <a href={'/pic/' + slide.id}>{slide.title} <ArrowUpRight strokeWidth={1.6} size={26} /></a>
        </h1>
        <a class="creator" href={'/artist/' + slide.userId}>{slide.artist}</a>
      </div>
    {/key}
    {#if slides.length > 1}
      <div class="controls">
        <div class="markers">
          {#each slides as image, i (image.id)}
            <button
              aria-label={'第 ' + (i + 1) + ' 幅'}
              aria-current={i === activeIndex ? 'true' : undefined}
              onclick={() => (index = i)}
            ></button>
          {/each}
        </div>
        <div class="buttons">
          <button aria-label="上一幅" onclick={() => step(-1)}><ChevronLeft size={20} /></button>
          <button aria-label="下一幅" onclick={() => step(1)}><ChevronRight size={20} /></button>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  section {
    margin-top: 24px;
    position: relative;
    overflow: hidden;
    isolation: isolate;
    color: white;
    border-radius: var(--a-radius-xl);
    height: clamp(290px, 23.2vw, 402px);
    background: #363943;
    box-shadow: var(--cover-shadow);
  }
  .art,
  .art::after {
    position: absolute;
    inset: 0;
  }
  .art {
    z-index: -1;
    animation: reveal 0.38s ease-out;
  }
  .hd {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 48%;
  }
  .art::after {
    content: '';
    background:
      linear-gradient(90deg, #0e172bbc, #10192943 48%, transparent 78%),
      linear-gradient(0deg, #0a162f60, transparent 54%);
  }
  .art:focus-visible {
    outline-offset: -5px;
    outline-color: white;
    border-radius: inherit;
  }
  .info {
    position: absolute;
    left: clamp(32px, 4vw, 80px);
    top: 47%;
    transform: translateY(-50%);
    max-width: 62%;
    display: grid;
    justify-items: start;
    text-shadow:
      0 1px 5px #0d1c3152,
      0 3px 15px #0d1c3160;
  }
  .label {
    display: flex;
    align-items: center;
    gap: 10px;
    text-transform: uppercase;
    font-weight: 540;
    font-size: 13px;
    letter-spacing: 0.19em;
  }
  h1 {
    text-shadow: inherit;
    max-width: 100%;
    font:
      650 clamp(34px, 3.35vw, 58px)/1.18 'Songti SC',
      'Noto Serif SC',
      'STSong',
      serif;
    letter-spacing: 0.04em;
    margin: 14px 0 12px;
    overflow-wrap: anywhere;
  }
  h1.long {
    font-size: clamp(25px, 2.25vw, 40px);
  }
  h1 a {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  h1 :global(svg) {
    vertical-align: 0.08em;
    transition: transform 0.2s;
    opacity: 0.92;
  }
  h1 a:hover :global(svg) {
    transform: translate(2px, -2px);
  }
  .creator {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 16px;
    letter-spacing: 0.03em;
  }
  .creator:hover {
    text-decoration: underline;
    text-underline-offset: 5px;
  }
  .controls {
    position: absolute;
    inset: auto 28px 22px clamp(32px, 4vw, 80px);
    display: flex;
    justify-content: space-between;
    align-items: center;
    pointer-events: none;
  }
  .markers,
  .buttons {
    display: flex;
    gap: 5px;
    align-items: center;
    pointer-events: auto;
  }
  .markers button {
    display: grid;
    align-items: center;
    width: 24px;
    height: 36px;
    transition: width 0.24s ease;
  }
  .markers button::after {
    content: '';
    display: block;
    height: 3px;
    border-radius: 4px;
    background: #ffffff72;
    box-shadow: 0 1px 4px #0003;
  }
  .markers button[aria-current] {
    width: 44px;
  }
  .markers button[aria-current]::after,
  .markers button:hover::after {
    background: white;
  }
  .buttons {
    gap: 10px;
  }
  .buttons button {
    width: 40px;
    height: 40px;
    border: 1px solid #ffffff65;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: #0c193437;
    box-shadow: var(--overlay-shadow);
    backdrop-filter: blur(10px);
  }
  .buttons button:hover {
    background: #ffffff55;
  }
  @keyframes reveal {
    from {
      opacity: 0.4;
    }
  }
  @media (max-width: 680px) {
    section {
      height: 240px;
      margin-top: 14px;
      border-radius: var(--a-radius-lg);
    }
    .info {
      top: 47%;
      left: 23px;
      max-width: calc(100% - 46px);
    }
    .label {
      font-size: 11px;
    }
    h1 {
      font-size: clamp(24px, 7.35vw, 30px);
      margin: 10px 0;
    }
    h1.long {
      font-size: 22px;
    }
    .creator {
      font-size: 14px;
    }
    .controls {
      inset: auto 14px 10px 23px;
    }
    .markers {
      gap: 4px;
    }
    .markers button {
      width: 22px;
    }
    .markers button[aria-current] {
      width: 27px;
    }
    .buttons {
      gap: 6px;
    }
    .buttons button {
      width: 33px;
      height: 33px;
    }
  }
</style>
