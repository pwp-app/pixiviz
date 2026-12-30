<script lang="ts">
  import Seo from '#lib/ui/Seo.svelte';
</script>

<Seo card="restricted" description="当前分享入口已关闭，暂不支持从此应用内打开 Pixiviz 分享链接。" />
<div class="wrap">
  <h1>当前分享入口已关闭</h1>
  <p>本站不接受营销导流，暂不支持从此应用内打开分享链接。</p>
</div>

<style>
  .wrap {
    padding-top: 20vh;
    text-align: center;
  }
  p {
    max-width: 32em;
    margin: 18px auto;
    color: var(--muted);
  }
</style>
