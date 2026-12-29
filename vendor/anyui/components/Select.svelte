<script lang="ts">
  import { fieldAttrs } from '../internal/fieldAttrs.js';
  import Icon from '@iconify/svelte';
  import { useFormField } from '../internal/formField.js';
  import { positionListbox, revealOption } from '../internal/listbox.js';
  import { selectKeydown, selectState } from '../internal/select.js';
  import type { ASelectItems } from '../types';

  let {
    items = [] as ASelectItems,
    modelValue = $bindable('' as string | number | (string | number)[] | null),
    width = '100%' as string | number,
    size = 'default',
    round = false,
    placeholder = '',
    disabled = false,
    multiple = false,
    expandIcon = 'ic:outline-expand-more',
    class: className = '',
    onUpdateModelValue = undefined,
    onChange = undefined,
    onBlur = undefined,
    ...attrs
  } = $props();
  const uid = $props.id();
  const dropdownId = 'a-select-dropdown-' + uid;
  const formattedWidth = $derived(typeof width === 'number' ? width + 'px' : width);
  let control = $state<HTMLInputElement>();
  let popup = $state<HTMLElement>();
  let active = $state(-1);
  const expanded = $derived(!disabled && active >= 0 && active < items.length);
  const selection = $derived(selectState(items, modelValue, multiple));
  const label = $derived(attrs['aria-label'] || placeholder || 'Select');
  const form = useFormField(() => {
    active = -1;
    modelValue = multiple ? [] : '';
    onUpdateModelValue?.(modelValue);
    onChange?.(modelValue);
  });
  $effect(() => { if (!expanded) active = -1; });
  $effect(() => { if (popup) return positionListbox(popup); });
  $effect(() => revealOption(popup, active));

  function choose(key: string | number) {
    if (disabled) return;
    const next = selection.toggle(key);
    modelValue = next;
    if (!multiple) active = -1;
    control?.focus({ preventScroll: true });
    onUpdateModelValue?.(next);
    onChange?.(next);
    form?.notifyChange();
  }
  function keydown(event: KeyboardEvent) {
    const last = selection.chosen.at(-1);
    selectKeydown(event, active, items.length, selection.first, index => { active = index; },
      index => choose(items[index].value), multiple && last ? () => choose(last.value) : undefined);
  }
</script>

<div class={['a-select__wrapper', round && 'a-select__wrapper--round', className]} style:width={formattedWidth}>
  <div class={['a-input a-select__inner a-input--has-postfix',
    size === 'small' && 'a-input--small', size === 'large' && 'a-input--large',
    round && 'a-input--round', disabled && 'a-input--disabled']}>
    <input {...attrs} {...fieldAttrs(form, attrs, multiple && selection.chosen.length ? dropdownId + '-tags' : undefined)} bind:this={control} class="a-select a-input__inner" role="combobox"
      value={selection.text} placeholder={multiple && selection.chosen.length ? '' : placeholder}
      {disabled} readonly autocomplete="off" aria-label={label}
      aria-expanded={expanded} aria-controls={expanded ? dropdownId : undefined}
      aria-activedescendant={expanded ? dropdownId + '-' + active : undefined}
      onclick={() => { active = expanded || !items.length ? -1 : Math.max(0, selection.first); }}
      onkeydown={keydown}
      onblur={event => { active = -1; onBlur?.(event); form?.notifyBlur(); }}
    />
    <div class="a-input__postfix">
      <Icon class={['a-select__icon a-icon', expanded && 'a-select__icon--expanded'].filter(Boolean).join(' ')} aria-hidden="true" icon={expandIcon} />
    </div>
    {#if multiple && selection.chosen.length}
      <div class="a-select__tags" id={dropdownId + '-tags'}>
        {#each selection.chosen as item (item.value)}
          <span class="a-select__tag">
            <span class="a-select__tag-text">{item.text}</span>
            <button class="a-select__tag-close" type="button" tabindex="-1" {disabled}
              aria-label={'Remove ' + item.text} onmousedown={event => event.preventDefault()}
              onclick={() => choose(item.value)}>
              <Icon class="a-icon" aria-hidden="true" icon="ic:round-close" />
            </button>
          </span>
        {/each}
      </div>
    {/if}
  </div>
  {#if expanded}
    <div bind:this={popup} id={dropdownId} class="a-select-dropdown__wrapper" role="listbox" tabindex="-1"
      aria-label={label} aria-multiselectable={multiple || undefined} onmousedown={event => event.preventDefault()}>
      <div class="a-select-dropdown">
        {#each items as item, index (item.value)}
          <!-- svelte-ignore a11y_click_events_have_key_events (the combobox handles all option keys) -->
          <div class={['a-select-dropdown__item', { 'a-select-dropdown__item--selected': selection.selected.has(item.value), 'a-select-dropdown__item--active': active === index }]} id={dropdownId + '-' + index} role="option" tabindex="-1"
            aria-selected={selection.selected.has(item.value)} onclick={() => choose(item.value)}>
            <span class="a-select-dropdown__item-text">{item.text}</span>
            {#if multiple && selection.selected.has(item.value)}
              <Icon class="a-select-dropdown__item-check a-icon" aria-hidden="true" icon="ic:round-check" />
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>
