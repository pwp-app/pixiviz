<script lang="ts">
  import type { Artist } from '#core/contracts.ts';
  import Picture from './Picture.svelte';
  let { user, size = 24, eager = false }: { user: Artist; size?: number; eager?: boolean } = $props();
</script>

<span style:width={'var(--avatar-size, ' + size + 'px)'} style:font-size={Math.max(11, size * 0.4) + 'px'}>
  <Picture src={user.profile_image_urls.medium} avatar={user.name} {eager} />
</span>

<style>
  span {
    flex: none;
    display: block;
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--soft);
    box-shadow: var(--edge-shadow);
    overflow: hidden;
  }
</style>
