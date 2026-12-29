<script lang="ts">
  import { fieldAttrs } from '../internal/fieldAttrs.js';
  import { onDestroy, untrack } from 'svelte';
  import { useFormField } from '../internal/formField.js';
  import type { HTMLInputAttributes } from 'svelte/elements';
  import { closedSuggestions, createSuggestions } from '../internal/autocomplete.js';
  import { positionListbox, revealOption } from '../internal/listbox.js';

  type Props = Omit<HTMLInputAttributes, 'value' | 'type'> & {
    modelValue?: string; options?: readonly string[];
    fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<readonly string[]>;
    minLength?: number; suggestionsLabel?: string; loadingText?: string; emptyText?: string; errorText?: string;
    onUpdateModelValue?: (value: string) => void; onChange?: (value: string) => void;
    onSelect?: (value: string) => void; onBlur?: (event: FocusEvent) => void;
  };
  let { modelValue = $bindable(''), options, fetchSuggestions, minLength, disabled, readonly,
    suggestionsLabel = 'Suggestions', loadingText = 'Loading…', emptyText = 'No suggestions', errorText = 'Unable to load suggestions',
    onUpdateModelValue, onChange, onSelect, onBlur, onfocus, onclick, oninput, onblur, onkeydown,
    oncompositionstart, oncompositionend, class: className = '', ...attrs }: Props = $props();
  const uid = $props.id();
  const listId = 'anyui-options-' + uid;
  let popup = $state<HTMLElement>();
  let text = $state(untrack(() => modelValue));
  let committed = untrack(() => modelValue);
  let suggestions = $state.raw(closedSuggestions);
  const menu = createSuggestions(next => { suggestions = next; });
  const config = $derived({ options, fetchSuggestions, minLength, disabled: !!disabled, readonly: !!readonly });
  $effect(() => {
    const next = modelValue;
    untrack(() => {
      if (next === text) return;
      committed = text = next;
      if (suggestions.open) menu.search(next, config);
    });
  });
  $effect(() => {
    const settings = config;
    untrack(() => { if (suggestions.open) menu.search(text, settings, true); });
  });
  $effect(() => { if (popup) return positionListbox(popup); });
  $effect(() => revealOption(popup, suggestions.active));
  function update(value: string) {
    if (text === value) return;
    text = modelValue = value;
    onUpdateModelValue?.(value);
  }
  function commit(validate = true) {
    if (text === committed) return;
    committed = text;
    onChange?.(text);
    if (validate) form?.notifyChange();
  }
  function select(value: string) { menu.close(); update(value); commit(); onSelect?.(value); }
  function input(value: string) { update(value); menu.search(value, config); }
  const form = useFormField(() => { menu.close(); update(''); commit(false); });
  onDestroy(menu.close);
</script>

<div class={['a-input a-autocomplete', disabled && 'a-input--disabled', className]}>
  <input {...attrs} {...fieldAttrs(form, attrs)} class="a-input__inner" type="text" autocomplete="off" role="combobox" aria-autocomplete="list"
    aria-expanded={suggestions.open} aria-controls={suggestions.open ? listId : undefined}
    aria-activedescendant={suggestions.active < 0 ? undefined : listId + '-' + suggestions.active}
    value={text} {disabled} {readonly}
    onfocus={event => { onfocus?.(event); menu.search(text, config); }}
    onclick={event => { onclick?.(event); menu.search(text, config); }}
    oninput={event => { input(event.currentTarget.value); oninput?.(event); }}
    onblur={event => { menu.composition(false); menu.close(); commit(); onblur?.(event); onBlur?.(event); form?.notifyBlur(); }}
    onkeydown={event => { onkeydown?.(event); if (!event.defaultPrevented) menu.keydown(event, config, select); }}
    oncompositionstart={event => { menu.composition(true); oncompositionstart?.(event); }}
    oncompositionend={event => {
      menu.composition(false);
      if (event.target === document.activeElement) input(event.currentTarget.value);
      oncompositionend?.(event);
    }} />
  {#if suggestions.open}
    <div bind:this={popup} class="a-autocomplete__popup">
      <div id={listId} role="listbox" aria-label={suggestionsLabel} aria-busy={suggestions.status === 'loading'}>
        {#each suggestions.items as item, index (index)}
          <!-- svelte-ignore a11y_click_events_have_key_events (the combobox input handles all option keys) -->
          <div role="option" tabindex="-1" id={listId + '-' + index} aria-selected={suggestions.active === index}
            onmousedown={event => event.preventDefault()} onclick={() => select(item)}>{item}</div>
        {/each}
      </div>
      {#if suggestions.status !== 'ready'}
        <div role="status">{suggestions.status === 'loading' ? loadingText : suggestions.status === 'error' ? errorText : emptyText}</div>
      {/if}
    </div>
  {/if}
</div>
