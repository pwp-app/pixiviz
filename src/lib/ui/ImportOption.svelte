<script lang="ts">
  import Arrow from '@lucide/svelte/icons/chevron-right';

  let {
    icon: Icon,
    title,
    hint,
    onclick,
    disabled = false,
  }: {
    icon: typeof Arrow;
    title: string;
    hint: string;
    onclick: () => void;
    disabled?: boolean;
  } = $props();
</script>

<button type="button" {onclick} {disabled}>
  <span class="glyph"><Icon size={21} strokeWidth={1.8} /></span>
  <span class="label">
    <strong>{title}</strong>
    <small class="muted">{hint}</small>
  </span>
  <Arrow size={17} class="muted" />
</button>

<style>
  button {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 13px;
    align-items: center;
    width: 100%;
    min-height: 66px;
    padding: 12px;
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    box-shadow: var(--edge-shadow);
    border: 1px solid var(--line);
    background: var(--surface);
    text-align: left;
    transition:
      background-color 0.15s,
      box-shadow 0.15s,
      border-color 0.15s;
  }
  @media (hover: hover) {
    button:hover:not(:disabled) {
      box-shadow: var(--control-shadow);
      border-color: var(--primary-30);
    }
  }
  button:active:not(:disabled) {
    background: var(--soft);
  }
  .label {
    display: grid;
    gap: 2px;
    overflow-wrap: anywhere;
  }
  strong {
    font-size: 15px;
    font-weight: 600;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 38px;
    aspect-ratio: 1;
    color: var(--accent);
    background: var(--tint);
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
  }
  @media (max-width: 360px) {
    button {
      padding: 10px;
      gap: 9px;
    }
  }
</style>
