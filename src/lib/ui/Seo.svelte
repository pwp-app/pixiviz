<script lang="ts">
  import { page } from '$app/state';
  import type { Gallery } from '#core/contracts.ts';
  import { pages, rankingList, shareText, snippet } from '#lib/seo.ts';

  let {
    card,
    path,
    title,
    description,
    tabTitle,
    alternateImage,
    imageAlt,
    ranking,
    type = 'website',
  }: {
    card: string;
    path?: string;
    title?: string;
    description?: string;
    tabTitle?: string;
    alternateImage?: string;
    imageAlt?: string;
    ranking?: Gallery | null;
    type?: 'website' | 'profile' | 'article';
  } = $props();

  const defaults = $derived(pages[card as keyof typeof pages]);
  const heading = $derived(snippet(title || defaults?.[0] || '发现插画', 80));
  const summary = $derived(snippet(description || defaults?.[1] || '在 Pixiviz 发现喜欢的插画与画师。'));
  const origin = $derived(page.data.siteOrigin || page.url.origin);
  const canonical = $derived(path && origin + path);
  const image = $derived(origin + '/og/' + card + '.png');
  const label = $derived(heading + ' | Pixiviz');
  const tab = $derived(shareText(tabTitle));
  const alt = $derived(snippet(shareText(imageAlt, label)));
  const structured = $derived.by(() => {
    if (!canonical || (ranking === undefined && card !== 'about')) return '';
    const site = {
      '@type': 'WebSite',
      '@id': origin + '/#website',
      name: 'Pixiviz',
      url: origin + '/',
      inLanguage: 'zh-CN',
    };
    const info = {
      '@type': card === 'about' ? 'AboutPage' : 'CollectionPage',
      '@id': canonical + '#page',
      name: heading,
      description: summary,
      url: canonical,
      inLanguage: 'zh-CN',
      isPartOf: path === '/' ? { '@id': site['@id'] } : site,
      mainEntity: card === 'about' ? site : rankingList(ranking ?? null, origin),
    };
    const data = path === '/' ? { ...site, description: summary, hasPart: info } : info;
    // Dynamic titles may contain HTML, including a closing script tag.
    return JSON.stringify({ '@context': 'https://schema.org', ...data }).replaceAll('<', '\\u003c');
  });
</script>

<svelte:head>
  <title>{tab ? snippet(tab, 80) + ' | Pixiviz' : label}</title>
  <meta name="description" content={summary} />
  {#if structured}
    <link rel="describedby" href={origin + '/llms.txt'} type="text/plain" />
  {/if}
  {#if canonical}
    <link rel="canonical" href={canonical} />
    <meta property="og:url" content={canonical} />
  {/if}
  <meta property="og:site_name" content="Pixiviz" />
  <meta property="og:locale" content="zh_CN" />
  <meta property="og:type" content={type} />
  <meta property="og:title" content={label} />
  <meta property="og:description" content={summary} />
  <meta property="og:image" content={image} />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content={alt} />
  {#if alternateImage}
    <meta property="og:image" content={new URL(alternateImage, origin).href} />
    <meta property="og:image:alt" content={heading} />
  {/if}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={label} />
  <meta name="twitter:description" content={summary} />
  <meta name="twitter:image" content={image} />
  <meta name="twitter:image:alt" content={alt} />
  {#if structured}
    {@html `<script type="application/ld+json">${structured}<\/script>`}
  {/if}
</svelte:head>
