<script lang="ts">
  let {
    round = false,
    size = 'default',
    color = '',
    bgColor = '',
    class: className = '',
    children = undefined,
  } = $props();
  const backgroundColor = $derived(bgColor || (color ? `color-mix(in srgb, ${color} 12%, transparent)` : undefined));
</script>

<div class="a-tag a-tag--{size} {round ? 'a-tag--round' : ''} {(color || bgColor) ? 'a-tag--custom-color' : ''} {className}" style:color={color || undefined} style:background-color={backgroundColor}>
  {@render children?.()}
</div>
