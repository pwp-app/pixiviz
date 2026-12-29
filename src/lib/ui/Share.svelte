<script lang="ts">
  import { QrCode } from '@any-design/anyui/svelte';
  import { page } from '$app/state';
  import Copy from '@lucide/svelte/icons/copy';
  import Share from '@lucide/svelte/icons/share';
  import type { Artwork } from '#core/contracts.ts';
  import Modal from './Modal.svelte';

  let { item, index, mobile, close }: { item: Artwork; index: number; mobile: boolean; close: () => void } =
    $props();
  let address = $derived(page.url.origin + '/pic/' + item.id);
  let url = $derived(
    address + (mobile ? '?mobileDownload=true&page=' + (index + 1) : index ? '?page=' + (index + 1) : ''),
  );
  let caption = $derived(item.title + ' / ' + item.user.name + ' | Pixiviz');
  let copied = $state('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      copied = '链接已复制';
    } catch {
      copied = '浏览器未允许复制，可长按链接手动复制。';
    }
  }
  async function share() {
    try {
      await navigator.share({ title: caption, url });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await copy();
    }
  }
</script>

<Modal title={mobile ? '手机扫码下载' : '分享作品'} {close}>
  <div class="stack">
    <div class="qr"><QrCode value={url} size={196} margin={3} ariaLabel="作品二维码" /></div>
    <p class="help">{mobile ? '在手机上扫码打开当前页，再点按下载原图。' : caption}</p>
    <input
      class="input"
      aria-label="作品链接"
      value={url}
      readonly
      onfocus={(e) => e.currentTarget.select()}
    />
    <div class="actions">
      <button class="btn primary" onclick={copy}><Copy size={16} />复制链接</button>
      {#if typeof navigator.share === 'function'}<button class="btn" onclick={share}>
          <Share size={16} />系统分享
        </button>{/if}
      <a
        class="text"
        target="_blank"
        rel="noreferrer"
        href={'https://service.weibo.com/share/share.php?url=' +
          encodeURIComponent(url) +
          '&title=' +
          encodeURIComponent(caption)}
      >
        微博
      </a>
      <a
        class="text"
        target="_blank"
        rel="noreferrer"
        href={'https://sns.qzone.qq.com/cgi-bin/qzshare/cgi_qzshare_onekey?url=' +
          encodeURIComponent(url) +
          '&title=' +
          encodeURIComponent(caption)}
      >
        QQ 空间
      </a>
    </div>
    {#if copied}<small role="status">{copied}</small>{/if}
  </div>
</Modal>

<style>
  .qr,
  .actions {
    display: flex;
    justify-content: center;
  }
  .qr :global(.a-qr-code) {
    background: white;
    border-radius: var(--a-radius);
    box-shadow: var(--card-shadow);
    overflow: hidden;
  }
  .stack {
    text-align: center;
  }
</style>
