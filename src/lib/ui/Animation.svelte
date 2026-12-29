<script lang="ts">
  import { onMount } from 'svelte';
  import Play from '@lucide/svelte/icons/play';
  import Pause from '@lucide/svelte/icons/pause';
  import { context } from '#lib/client/site.svelte.ts';
  import { call } from '#lib/api.ts';
  import { download, filename } from '#lib/client/media.ts';
  import { decode } from '#lib/client/animation.ts';
  import { explain } from '#lib/client/errors.ts';
  import type { Artwork, Animation } from '#core/contracts.ts';

  let { item, frame = $bindable('') }: { item: Artwork; frame?: string } = $props();
  const app = context();
  const controller = new AbortController();
  let animation = $state.raw<Animation['ugoira_metadata']>();
  let archive: Blob | undefined;
  let urls: string[] = [];
  let current = 0;
  let timer: ReturnType<typeof setTimeout>;
  let playing = $state(false);
  let loading = $state(false);
  let error = $state('');
  let progress = $state(0);

  async function prepare() {
    if (loading) return;
    loading = true;
    error = '';
    try {
      if (!animation) {
        const result = await call(fetch, app.config, 'ugoira/meta', { id: item.id }, controller.signal);
        if (!result.value) throw new Error(result.error);
        animation = result.value.ugoira_metadata;
      }
      if (!urls.length) {
        archive ??= await download(
          animation.zip_urls.medium,
          app.files,
          controller.signal,
          (fraction) => (progress = fraction),
        );
        const blobs = await decode(archive, animation.frames, false, controller.signal);
        urls = blobs.map((blob) => URL.createObjectURL(blob));
      }
      playing = true;
      step();
    } catch (cause) {
      if (!controller.signal.aborted) error = explain(cause, explain('animation_failed'));
    } finally {
      loading = false;
    }
  }
  function step() {
    if (!playing || !animation || !urls.length) return;
    frame = urls[current];
    const delay = animation.frames[current].delay;
    current = (current + 1) % urls.length;
    timer = setTimeout(step, delay);
  }
  function pause() {
    clearTimeout(timer);
    playing = false;
  }
  function save(gif: boolean) {
    const data = animation;
    if (!data) return;
    const existing = archive;
    app.downloads.add(filename(item, app.templates, 0, gif ? 'gif' : 'zip'), async (signal, update) => {
      const zip =
        existing ||
        (await download(data.zip_urls.medium, app.files, signal, (p) => update(gif ? p * 0.3 : p)));
      if (!gif) return zip;
      return decode(zip, data.frames, true, signal, (p) => update(0.3 + 0.7 * p));
    });
  }
  onMount(() => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) void prepare();
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) pause();
      },
      { signal: controller.signal },
    );
    return () => {
      controller.abort();
      pause();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  });
</script>

<div class="actions">
  <button class="btn" disabled={loading} onclick={() => (playing ? pause() : prepare())}>
    {#if playing}<Pause size={16} />暂停{:else}<Play size={16} />{loading
        ? '加载动图 ' + Math.round(progress * 100) + '%'
        : '播放动图'}{/if}
  </button>
  {#if animation}
    <button class="btn" onclick={() => save(true)}>导出 GIF</button>
    <button class="text" onclick={() => save(false)}>下载源文件</button>
  {/if}
  {#if error}<small class="danger" role="alert">{error}</small>{/if}
</div>

<style>
  .actions {
    margin: 14px 12px 0;
    justify-content: center;
  }
</style>
