<script lang="ts">
  import { page } from '$app/state';
  import Empty from '#lib/ui/Empty.svelte';
  import Seo from '#lib/ui/Seo.svelte';

  const title = $derived(
    page.error?.message === 'admin_required'
      ? '需要管理员权限'
      : page.status === 404
        ? '没有找到这个页面'
        : '页面暂时打不开',
  );
  const message = $derived(
    page.error?.message === 'admin_required'
      ? '请用有管理权限的邮箱账号登录。'
      : page.status === 404
        ? '请确认链接是否完整。'
        : '请检查网络连接后重试。',
  );
</script>

<Seo card="error" title={page.status + ' · ' + title} description={message} />
<h1 class="sr-only">页面错误 {page.status}</h1>
<Empty {title} {message} home />
