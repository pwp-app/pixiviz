<script lang="ts">
  import { Autocomplete } from '@any-design/anyui/svelte';
  import Picker from './Picker.svelte';
  import Search from '@lucide/svelte/icons/search';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { context } from '#lib/client/site.svelte.ts';
  import { call } from '#lib/api.ts';
  import { target } from '#lib/links.ts';

  let { mobile = false }: { mobile?: boolean } = $props();
  const app = context();
  let query = $state('');
  let artist = $state(false);
  let root: HTMLElement;
  $effect(() => {
    query = page.data.keyword || '';
    artist = page.route.id === '/usearch/[keyword]';
  });
  function submit(input: string) {
    const path = target(input, artist);
    if (!path) return;
    root.querySelector<HTMLInputElement>('input:not([readonly])')?.blur();
    app.panel = null;
    void goto(path, { invalidateAll: path === page.url.pathname + page.url.search });
  }
  async function suggestions(keyword: string, signal: AbortSignal) {
    if (artist || /^\d+$|^https?:/i.test(keyword)) return [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 280);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    signal.throwIfAborted();
    const result = await call(fetch, app.config, 'search/suggestions', { keyword }, signal);
    if (!result.value) throw new Error(result.error);
    return result.value;
  }
</script>

<search bind:this={root} class={{ mobile }}>
  <form
    onsubmit={(event) => {
      event.preventDefault();
      submit(query);
    }}
  >
    <div class="scope">
      <Picker
        compact
        width="66px"
        label="搜索类型"
        disabled={!app.settings.search}
        value={artist ? 'artist' : 'work'}
        items={[
          { value: 'work', text: '作品' },
          { value: 'artist', text: '画师' },
        ]}
        onchange={(value) => (artist = value === 'artist')}
      />
    </div>
    <Autocomplete
      bind:modelValue={query}
      fetchSuggestions={suggestions}
      onSelect={submit}
      disabled={!app.settings.search}
      placeholder={app.settings.search
        ? artist
          ? '搜索画师或输入 ID'
          : '搜索插画、标签或 ID'
        : '搜索暂时关闭'}
      aria-label={artist ? '搜索画师' : '搜索插画'}
      minLength={artist || /^\d+$|^https?:/i.test(query) ? 101 : 1}
      maxlength={100}
      enterkeyhint="search"
      suggestionsLabel="关键词建议"
      loadingText="查找中…"
      emptyText="按回车直接搜索"
      errorText="暂无建议，按回车搜索"
    />
    <button aria-label="搜索" disabled={!app.settings.search}><Search size={19} strokeWidth={2.1} /></button>
  </form>
</search>

<style>
  search {
    min-width: 0;
    width: 100%;
  }
  form {
    display: flex;
    align-items: center;
    position: relative;
    border: 1px solid transparent;
    background: var(--soft);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    box-shadow: var(--control-shadow);
    height: 42px;
    padding-inline: 4px;
    transition:
      box-shadow 0.2s,
      background 0.2s;
  }
  form:focus-within {
    box-shadow: var(--a-focus-ring), var(--control-shadow);
    border-color: var(--rose);
    background: var(--surface);
  }
  .scope {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    position: relative;
    font-size: 13px;
    font-weight: 550;
    color: var(--muted);
  }
  .scope::after {
    content: '';
    background: var(--muted);
    opacity: 0.23;
    height: 14px;
    width: 1px;
  }
  search :global(.a-autocomplete) {
    min-width: 0;
    flex: 1;
  }
  search form :global(.a-autocomplete .a-input__inner),
  search form :global(.a-autocomplete .a-input__inner:focus),
  search form :global(.a-autocomplete .a-input__inner:hover) {
    width: 100%;
    height: 38px;
    color: var(--text);
    font-size: 14px;
    padding: 0 6px 0 13px;
    background: none;
    box-shadow: none;
    border: none;
    outline: none;
  }
  search form :global(.a-autocomplete .a-input__inner::placeholder) {
    color: var(--muted);
    opacity: 1;
  }
  button {
    display: grid;
    place-items: center;
    color: var(--muted);
    height: 36px;
    width: 38px;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
  }
  button:hover {
    color: var(--accent);
  }
  .mobile form {
    height: 50px;
  }
  .mobile form :global(.a-autocomplete .a-input__inner) {
    font-size: 16px;
  }
</style>
