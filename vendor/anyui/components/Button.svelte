<script lang="ts">
  import Icon from '@iconify/svelte';
  let {
    type = 'default',
    size = 'default',
    round = false,
    anim = false,
    disabled = false,
    fill = false,
    textShadow = false,
    loading = false,
    icon = '',
    iconPosition = 'leading',
    loadingIcon = 'quill:loading-spin',
    class: className = '',
    children = undefined,
    onClick = undefined,
    ...rest
  } = $props();
  let spacePressed = false;
  const hasContent = $derived(Boolean(children));
</script>

<div
  {...rest}
  class="a-button a-button--{type} {size !== 'default' ? `a-button--${size}` : ''} {round ? 'a-button--round' : ''} {fill ? 'a-button--fill' : ''} {anim ? 'a-button--anim' : ''} {disabled ? 'a-button--disabled' : ''} {icon ? 'a-button--icon' : ''} {icon && hasContent && iconPosition === 'leading' && !loading ? 'a-button--icon-leading' : ''} {icon && hasContent && iconPosition === 'trailing' && !loading ? 'a-button--icon-trailing' : ''} {loading ? 'a-button--loading' : ''} {textShadow ? 'a-button--text-shadow' : ''} {className}"
  role="button"
  tabindex={disabled || loading ? -1 : 0}
  aria-disabled={disabled || loading}
  aria-busy={loading || undefined}
  onclick={(event) => !disabled && !loading && onClick?.(event)}
  onblur={(event) => { spacePressed = false; rest.onblur?.(event); }}
  onkeydown={(event) => {
    rest.onkeydown?.(event);
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (event.key === ' ' && !event.repeat) spacePressed = !disabled && !loading;
    if (event.key === 'Enter' && !event.repeat && !disabled && !loading) event.currentTarget.click();
  }}
  onkeyup={(event) => {
    rest.onkeyup?.(event);
    if (event.target !== event.currentTarget || event.key !== ' ' || !spacePressed) return;
    spacePressed = false;
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (!disabled && !loading) event.currentTarget.click();
  }}
>
  {#if icon && iconPosition === 'leading' && !loading}<Icon class="a-icon" aria-hidden="true" icon={icon} />{/if}
  {#if loading}
    <span class="a-button__loading">
      <span class="a-button__spinner">
        <Icon class="a-icon" aria-hidden="true" icon={loadingIcon} />
      </span>
    </span>
  {/if}
  <span class="a-button__inner" style:opacity={loading ? 0 : 1}>{@render children?.()}</span>
  {#if icon && iconPosition === 'trailing' && !loading}<Icon class="a-icon" aria-hidden="true" icon={icon} />{/if}
</div>
