<script lang="ts">
  import { Select } from '@any-design/anyui/svelte';
  import Down from '@lucide/svelte/icons/chevron-down';

  let {
    label,
    value,
    items,
    onchange,
    compact = false,
    width = '100%',
    disabled = false,
  }: {
    label: string;
    value: string;
    items: { text: string; value: string }[];
    onchange: (value: string) => void;
    compact?: boolean;
    width?: string;
    disabled?: boolean;
  } = $props();
  const selected = $derived(items.some((item) => item.value === value) ? value : items[0]?.value || '');
</script>

<div class={['picker', { compact }]} style:width>
  <Select
    {items}
    modelValue={selected}
    aria-label={label}
    {disabled}
    expandIcon=""
    onChange={(choice: string) => {
      if (choice !== value) onchange(choice);
    }}
  />
  <span><Down size={compact ? 14 : 16} strokeWidth={2} /></span>
</div>

<style>
  .picker {
    display: flex;
    flex-shrink: 0;
    max-width: 100%;
    min-width: 0;
    position: relative;
    color: var(--text);
    --a-control-height: 44px;
    --a-input-trailing-space: 35px;
    --a-item-hover-bg: var(--soft);
    --a-surface-border-color: var(--line);
    --a-item-selected-bg: var(--tint);
    --a-item-selected-color: var(--accent);
  }
  .picker :global(.a-input__postfix) {
    display: none;
  }
  .picker > span {
    display: grid;
    position: absolute;
    top: 50%;
    right: 12px;
    color: var(--muted);
    pointer-events: none;
    transform: translateY(-50%);
    transition: transform 0.15s;
  }
  .picker:has(:global([aria-expanded='true'])) > span {
    transform: translateY(-50%) rotate(180deg);
  }
  .picker :global(.a-select.a-input__inner) {
    border: 1px solid var(--line);
    letter-spacing: 0;
    background: var(--surface);
    box-shadow: var(--control-shadow);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    font-size: 14px;
    font-weight: 550;
    user-select: none;
    caret-color: transparent;
  }
  .picker :global(.a-input__inner:is(:focus-visible, [aria-expanded='true'])) {
    border-color: var(--accent);
    box-shadow: var(--a-focus-ring), var(--control-shadow);
  }
  .picker :global(.a-select-dropdown__wrapper) {
    box-shadow: var(--float-shadow);
    border-radius: var(--a-radius);
  }
  .picker :global(.a-select-dropdown__item) {
    min-height: 40px;
    gap: 7px;
    font-weight: 500;
    font-size: 14px;
    text-align: left;
    padding-inline: 10px;
  }
  .picker :global(.a-select-dropdown__item--selected) {
    font-weight: 600;
  }
  .picker :global(.a-select-dropdown__item--selected::after) {
    content: '';
    display: block;
    width: 6px;
    height: 11px;
    border: solid currentColor;
    border-width: 0 2px 2px 0;
    transform: translateY(-1px) rotate(45deg);
    margin-right: 3px;
    flex-shrink: 0;
  }
  .picker:has(:global(:focus:not(:focus-visible))) :global(.a-select-dropdown__item--selected) {
    outline: none;
  }
  .compact {
    --a-control-height: 38px;
    --a-input-trailing-space: 25px;
  }
  .compact > span {
    right: 9px;
  }
  .picker.compact :global(.a-select.a-input__inner) {
    padding-left: 9px;
    font-size: 13px;
    background: transparent;
    border: 0;
    box-shadow: none;
    color: var(--muted);
  }
  .compact :global(.a-select-dropdown__wrapper) {
    min-width: 110px;
  }
  @media (pointer: coarse) {
    .picker :global(.a-select-dropdown__item) {
      min-height: 48px;
    }
    .compact {
      --a-control-height: 44px;
    }
  }
</style>
