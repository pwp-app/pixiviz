<script lang="ts">
  import type { Snippet } from 'svelte';
  import Seo from './Seo.svelte';
  import Arrow from '@lucide/svelte/icons/arrow-right';
  import Shield from '@lucide/svelte/icons/shield-check';
  import FileText from '@lucide/svelte/icons/file-text';
  import Compass from '@lucide/svelte/icons/compass';

  const pages = {
    about: { title: '关于 Pixiviz', href: '/about', icon: Compass },
    privacy: { title: '隐私说明', href: '/privacy', icon: Shield },
    tos: { title: '服务条款', href: '/tos', icon: FileText },
  };
  let {
    current,
    summary,
    children,
  }: {
    current: keyof typeof pages;
    summary: string;
    children: Snippet;
  } = $props();
  const active = $derived(pages[current]);
  const related = $derived(current === 'privacy' ? pages.tos : pages.privacy);
</script>

<Seo card={current} path={active.href} description={summary} />

<article class="wrap">
  <header>
    <div class="heading">
      <h1 class="row">
        <span><active.icon size={24} aria-hidden="true" /></span>
        {active.title}
      </h1>
      <a class="text" href={related.href}>{related.title}<Arrow size={16} aria-hidden="true" /></a>
    </div>
    <p class="muted">{summary}</p>
  </header>
  {@render children()}
</article>

<style>
  article {
    max-width: 52rem;
    font-size: 1rem;
    line-height: 1.85;
  }
  header {
    padding-block-end: 1.5rem;
  }
  header p {
    text-wrap: balance;
  }
  .heading {
    margin-block-end: 1rem;
  }
  h1 {
    gap: 12px;
  }
  h1 span {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: var(--accent);
    background: var(--tint);
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
  }
  article :global(section) {
    display: grid;
    gap: 0.5rem 2rem;
    padding-block: clamp(1.25rem, 3vw, 1.75rem);
    border-top: 1px solid var(--line);
  }
  article :global(h2) {
    font-size: 1.125rem;
    line-height: 1.6;
    letter-spacing: 0;
  }
  article :global(section p) {
    text-wrap: pretty;
  }
  article :global(.link) {
    justify-self: start;
  }
  @media (min-width: 48rem) {
    article :global(section) {
      grid-template-columns: 9rem minmax(0, 1fr);
    }
    article :global(section > :not(h2)) {
      grid-column: 2;
    }
  }
</style>
