<script lang="ts">
  import { onMount } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { prefersReducedMotion, Tween } from 'svelte/motion';
  import Left from '@lucide/svelte/icons/chevron-left';
  import Right from '@lucide/svelte/icons/chevron-right';
  import Close from '@lucide/svelte/icons/x';
  import Plus from '@lucide/svelte/icons/zoom-in';
  import Minus from '@lucide/svelte/icons/zoom-out';
  import Expand from '@lucide/svelte/icons/maximize';
  import Download from '@lucide/svelte/icons/download';
  import Picture from './Picture.svelte';
  import type { Images } from '#core/contracts.ts';

  let {
    frame,
    title,
    src,
    ratio,
    blurhash,
    index,
    count,
    close,
    turn,
    save,
  }: {
    frame: string;
    title: string;
    src: Images;
    ratio: number;
    blurhash?: string;
    index: number;
    count: number;
    close: () => void;
    turn: (index: number) => void;
    save: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let host: HTMLElement | null;
  const fit = { scale: 1, x: 0, y: 0 };
  const view = new Tween(fit, { easing: cubicOut });
  const scale = $derived(view.target.scale);
  let active = $state(false);
  let coarse = $state(false);
  let pointer: { x: number; y: number; id: number } | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let moved = false;
  let closing = false;
  function dismiss() {
    if (closing) return;
    closing = true;
    close();
  }
  function reveal(event?: PointerEvent) {
    if (event?.pointerType === 'touch') return;
    active = true;
    clearTimeout(idle);
    idle = setTimeout(() => {
      active = false;
    }, 1800);
  }
  function conceal() {
    clearTimeout(idle);
    active = false;
  }
  function bounded(scale: number, x: number, y: number) {
    const { clientWidth: width, clientHeight: height } = dialog;
    const mx = Math.max(0, (Math.min(width, height * ratio) * scale - width) / 2);
    const my = Math.max(0, (Math.min(height, width / ratio) * scale - height) / 2);
    return { scale, x: Math.max(-mx, Math.min(mx, x)), y: Math.max(-my, Math.min(my, y)) };
  }
  function zoom(value: number, focus?: MouseEvent) {
    const next = Math.max(1, Math.min(6, value));
    if (next === scale) return;
    // Accumulate wheel input against the target, keeping the point under the cursor in place.
    const factor = next / scale;
    const cx = focus ? focus.clientX - dialog.clientWidth / 2 : 0;
    const cy = focus ? focus.clientY - dialog.clientHeight / 2 : 0;
    const x = cx + (view.target.x - cx) * factor;
    const y = cy + (view.target.y - cy) * factor;
    void view.set(bounded(next, x, y), {
      duration: prefersReducedMotion.current ? 0 : focus?.type === 'wheel' ? 120 : 200,
    });
  }
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || !event.deltaY) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? dialog.clientHeight : 1;
    const pixels = Math.max(-120, Math.min(120, event.deltaY * unit));
    zoom(scale * Math.exp(-pixels * 0.002), event);
    reveal();
  }
  $effect.pre(() => {
    if (index >= 0) void view.set(fit, { duration: 0 });
    pointer = undefined;
  });
  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    pointer = { x: event.clientX, y: event.clientY, id: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    moved = false;
  }
  function move(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    moved ||= Math.abs(dx) + Math.abs(dy) > 6;
    if (!moved || scale === 1) return;
    // Zoom can advance between pointerdown and the first drag. Pick up the rendered position.
    const current = view.current;
    void view.set(bounded(current.scale, current.x + dx, current.y + dy), { duration: 0 });
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }
  function up(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = pointer.x - event.clientX;
    const dy = event.clientY - pointer.y;
    if (scale === 1) {
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) turn(index + Math.sign(dx));
      else if (coarse && dy > 65 && dy > Math.abs(dx) * 1.5) dismiss();
    }
    pointer = undefined;
  }
  function keys(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') turn(index - 1);
    else if (event.key === 'ArrowRight') turn(index + 1);
    else if (event.key === '+' || event.key === '=') zoom(scale + 0.5);
    else if (event.key === '-') zoom(scale - 0.5);
    else if (event.key === '0') zoom(1);
    else return;
    event.preventDefault();
  }
  function fullscreen() {
    if (host && document.fullscreenElement === host) void document.exitFullscreen().catch(() => {});
    else void host?.requestFullscreen?.().catch(() => {});
  }
  onMount(() => {
    coarse = matchMedia('(hover: none)').matches;
    host = dialog.parentElement;
    dialog.showModal();
    return () => {
      clearTimeout(idle);
      void view.set(fit, { duration: 0 });
      if (host && document.fullscreenElement === host) void document.exitFullscreen().catch(() => {});
      dialog.close();
    };
  });
</script>

<dialog
  bind:this={dialog}
  class={{ active }}
  aria-label={'查看原图 ' + title}
  oncancel={(event) => {
    event.preventDefault();
    dismiss();
  }}
  onkeydown={keys}
  onpointermove={reveal}
  onpointerleave={conceal}
>
  <button
    class={['surface', { enlarged: scale > 1 }]}
    aria-label={scale > 1 ? '还原图片' : coarse ? '关闭大图' : '放大图片'}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (pointer = undefined)}
    onclick={(event) => {
      if (!moved) {
        if (coarse && scale === 1) dismiss();
        else zoom(scale > 1 ? 1 : 2, event.detail ? event : undefined);
      }
      moved = false;
    }}
    onwheel={wheel}
  >
    <span
      style:--view-transform={`translate(${view.current.x}px, ${view.current.y}px) scale(${view.current.scale})`}
    >
      {#if frame}<img src={frame} alt={title} style="width:100%;height:100%;object-fit:contain" />{:else}
        {#key index}
          <Picture
            src={src.original || src.large}
            fallback={src.large}
            {blurhash}
            stageAspect={ratio}
            alt={title}
            fit="contain"
            priority
          />
        {/key}
      {/if}
    </span>
  </button>
  <button class="icon close" aria-label="关闭大图" onclick={dismiss}><Close size={24} /></button>
  {#if count > 1}
    <button class="icon prev" aria-label="上一页" disabled={index === 0} onclick={() => turn(index - 1)}>
      <Left />
    </button>
    <button
      class="icon next"
      aria-label="下一页"
      disabled={index + 1 === count}
      onclick={() => turn(index + 1)}
    >
      <Right />
    </button>
  {/if}
  <div class="controls">
    {#if count > 1}<small>{index + 1} / {count}</small>{/if}
    <button class="icon" aria-label="缩小" disabled={scale === 1} onclick={() => zoom(scale - 0.5)}>
      <Minus size={20} />
    </button>
    <button class="percent" onclick={() => zoom(1)} aria-label="还原比例">
      {Math.round(view.current.scale * 100)}%
    </button>
    <button class="icon" aria-label="放大" disabled={scale >= 6} onclick={() => zoom(scale + 0.5)}>
      <Plus size={20} />
    </button>
    <button class="icon full" aria-label="切换全屏" onclick={fullscreen}><Expand size={19} /></button>
    {#if src.original}<button class="icon" aria-label="下载原图" onclick={save}>
        <Download size={20} />
      </button>{/if}
  </div>
</dialog>

<style>
  dialog {
    position: fixed;
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    border: 0;
    background: #090a0cf7;
    color: white;
    overflow: clip;
  }
  dialog:modal,
  dialog::backdrop {
    overscroll-behavior: contain;
  }
  dialog::backdrop {
    background: #08090b;
    overflow: hidden;
  }
  .surface {
    width: 100%;
    height: 100%;
    touch-action: pinch-zoom;
    display: block;
    cursor: zoom-in;
    outline-offset: -5px;
  }
  .surface:active {
    transform: none;
  }
  .surface.enlarged {
    cursor: grab;
  }
  .surface.enlarged:active {
    cursor: grabbing;
  }
  .surface span {
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
    user-select: none;
  }
  .surface span :global(img),
  .surface span :global(canvas) {
    transform: var(--view-transform);
  }
  .icon {
    border-radius: 50%;
    corner-shape: round;
  }
  .icon:hover {
    color: white;
    background: #fff3;
  }
  .controls,
  dialog > .icon {
    position: absolute;
    background: #17181dd6;
    box-shadow: var(--overlay-shadow);
    padding: 4px;
    border: 1px solid #ffffff24;
    backdrop-filter: blur(14px);
    opacity: 0;
    transition:
      opacity 0.22s ease,
      color 0.16s,
      background-color 0.16s,
      box-shadow 0.16s,
      transform 0.16s;
  }
  dialog.active :is(.controls, .close, .prev, .next),
  dialog:has(.controls:hover, > .icon:hover, .controls :focus-visible, > .icon:focus-visible)
    :is(.controls, .close, .prev, .next) {
    opacity: 1;
  }
  dialog > .icon {
    width: 44px;
    height: 44px;
  }
  dialog > .icon:hover {
    background: #414149dc;
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: 30px;
    left: 50%;
    bottom: calc(22px + var(--safe));
    transform: translateX(-50%);
  }
  small {
    white-space: nowrap;
    padding: 0 10px;
    border-right: 1px solid #fff5;
  }
  .percent {
    font-size: 14px;
    width: 48px;
    font-variant-numeric: tabular-nums;
  }
  .close {
    top: calc(18px + env(safe-area-inset-top));
    right: 18px;
  }
  .prev,
  .next {
    top: calc(50% - 22px);
  }
  .prev {
    left: 12px;
  }
  .next {
    right: 12px;
  }
  @media (max-width: 680px) {
    .full {
      display: none;
    }
    dialog > .icon {
      width: 36px;
      height: 36px;
    }
  }
  @media (hover: none) {
    .controls,
    dialog > .icon {
      display: none;
    }
    .surface {
      cursor: default;
    }
  }
</style>
