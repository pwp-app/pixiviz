<script lang="ts">
  import { onMount } from 'svelte';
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
    index,
    count,
    close,
    turn,
    save,
  }: {
    frame: string;
    title: string;
    src: Images;
    index: number;
    count: number;
    close: () => void;
    turn: (index: number) => void;
    save: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let host: HTMLElement | null;
  let scale = $state(1);
  let x = $state(0);
  let y = $state(0);
  let pointer: { x: number; y: number; left: number; top: number; id: number } | undefined;
  let moved = false;
  function zoom(value: number) {
    scale = Math.max(1, Math.min(6, value));
    if (value <= 1) x = y = 0;
  }
  $effect(() => {
    if (index >= 0) zoom(1);
  });
  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    pointer = { x: event.clientX, y: event.clientY, left: x, top: y, id: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    moved = false;
  }
  function move(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    moved ||= Math.abs(dx) + Math.abs(dy) > 6;
    if (scale === 1) return;
    const mx = (window.innerWidth * (scale - 1)) / 2;
    const my = (window.innerHeight * (scale - 1)) / 2;
    x = Math.max(-mx, Math.min(mx, pointer.left + dx));
    y = Math.max(-my, Math.min(my, pointer.top + dy));
  }
  function up(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const delta = pointer.x - event.clientX;
    if (scale === 1 && Math.abs(delta) > 55) turn(index + Math.sign(delta));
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
    host = dialog.parentElement;
    dialog.showModal();
    return () => {
      if (host && document.fullscreenElement === host) void document.exitFullscreen().catch(() => {});
      dialog.close();
    };
  });
</script>

<dialog bind:this={dialog} aria-label={'查看原图 ' + title} oncancel={close} onkeydown={keys}>
  <button
    class={['surface', { enlarged: scale > 1 }]}
    aria-label={scale > 1 ? '还原图片' : '放大图片'}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (pointer = undefined)}
    onclick={() => {
      if (!moved) zoom(scale > 1 ? 1 : 2);
      moved = false;
    }}
    onwheel={(e) => {
      if (!e.ctrlKey) zoom(scale + (e.deltaY < 0 ? 0.25 : -0.25));
    }}
  >
    <span style:transform={'translate(' + x + 'px, ' + y + 'px) scale(' + scale + ')'}>
      {#if frame}<img
          src={frame}
          alt={title}
          style="width:100%;height:100%;object-fit:contain"
        />{:else}<Picture
          src={src.original || src.large}
          fallback={src.large}
          alt={title}
          fit="contain"
          priority
        />{/if}
    </span>
  </button>
  <button class="icon close" aria-label="关闭大图" onclick={close}><Close size={24} /></button>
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
    <button class="percent" onclick={() => zoom(1)} aria-label="还原比例">{Math.round(scale * 100)}%</button>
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
</style>
