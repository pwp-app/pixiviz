<script lang="ts">
  import { page } from '$app/state';
  import Seo from '#lib/ui/Seo.svelte';
  import { publicPath } from '#lib/links.ts';
  import CloudOff from '@lucide/svelte/icons/cloud-off';
</script>

<Seo
  card="offline"
  path="/offline"
  description="离线时查看这台设备上的收藏和浏览历史，恢复联网后可回到刚才的页面。"
/>
<section class="wrap">
  <CloudOff size={42} strokeWidth={1.5} />
  <h1>暂时无法连接</h1>
  <p class="muted">可以先看看这台设备上收藏或浏览过的作品。</p>
  <div class="actions">
    <a class="btn primary" href="/collection" data-sveltekit-reload>收藏夹</a>
    <a class="btn" href="/history" data-sveltekit-reload>浏览历史</a>
  </div>
  <a href={publicPath(page.url.searchParams.get('from'))} data-sveltekit-reload class="link">重新连接</a>
</section>

<style>
  section {
    display: grid;
    justify-items: center;
    padding-block: 14svh;
    gap: 16px;
    text-align: center;
  }
  h1 {
    font-size: 26px;
  }
  .actions {
    margin: 10px 0;
  }
</style>
