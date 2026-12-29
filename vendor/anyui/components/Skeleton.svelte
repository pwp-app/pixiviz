<script lang="ts">
  import type { HTMLAttributes } from 'svelte/elements';

  type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
    shape?: 'line' | 'circle' | 'block';
    animated?: boolean;
  };
  let { shape = 'line', animated = true, class: className, ...attrs }: Props = $props();
</script>

<span {...attrs} aria-hidden="true" class={['a-skeleton', `a-skeleton--${shape}`, className, { 'a-skeleton--animated': animated }]}></span>
