<script lang="ts">
  import { snapshot } from '$app/navigation';
  import { safeLink } from '#core/contracts.ts';
  import { numberText } from '#lib/links.ts';
  import { shareText } from '#lib/seo.ts';
  import Seo from '#lib/ui/Seo.svelte';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Picture from '#lib/ui/Picture.svelte';
  import Description from '#lib/ui/Description.svelte';
  import Feed from '#lib/ui/Feed.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Link from '@lucide/svelte/icons/external-link';
  import Pin from '@lucide/svelte/icons/map-pin';
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
  let feed = $state<Feed>();
  snapshot({
    id: 'artist-feed',
    capture: () => feed?.capture(),
    restore: (value) => feed?.restore(value),
  });
  let details = $derived(data.profile.value?.profile);
  let user = $derived(data.profile.value?.user);
  const artist = $derived(user ? shareText(user.name, '画师 ' + user.id) : '');
  const cover = $derived(data.works.value?.illusts.find((item) => item.user.id === user?.id));
  let total = $derived((details?.total_illusts || 0) + (details?.total_manga || 0));
</script>

{#if details && user}
  <Seo
    type="profile"
    card={'artist/' + user.id}
    imageAlt={cover && user.name + ' 的作品《' + cover.title + '》'}
    path={'/artist/' + user.id}
    title={artist + ' 的作品与简介'}
    description={'浏览 ' +
      artist +
      ' 的插画和漫画。' +
      shareText(user.comment, '查看画师简介，发现更多作品。')}
  />
{:else}
  <Seo card="profile" description="这位画师的主页暂时无法展示。" />
{/if}
<div class="wrap">
  {#if details && user}
    {#if details.background_image_url}
      <div class="cover"><Picture src={details.background_image_url} priority /></div>
    {/if}
    <section class={{ overlap: details.background_image_url }}>
      <div class="identity">
        <div class="avatar"><Avatar {user} size={92} eager /></div>
        <div class="about">
          <h1>{user.name}</h1>
          <div class="actions muted">
            {#if user.account}<span>@{user.account}</span>{/if}
            <span>ID {user.id}</span>
            {#if details.region}<span class="row"><Pin size={14} />{details.region}</span>{/if}
          </div>
        </div>
        <div class="actions external">
          {#if safeLink(details.webpage)}<a
              class="text"
              href={details.webpage}
              target="_blank"
              rel="noreferrer"
            >
              个人网站<Link size={15} />
            </a>{/if}
          {#if safeLink(details.twitter_url)}<a
              class="text"
              href={details.twitter_url}
              target="_blank"
              rel="noreferrer"
            >
              X<Link size={15} />
            </a>{/if}
          <a
            class="btn"
            href={'https://www.pixiv.net/users/' + user.id}
            target="_blank"
            rel="noreferrer"
            referrerpolicy="no-referrer"
          >
            原站主页<Link size={16} />
          </a>
        </div>
      </div>
      {#if user.comment}{#key user.id}<Description text={user.comment} profile />{/key}{/if}
    </section>
    <div class="heading">
      <div class="headline">
        <h2>全部作品</h2>
        {#if total}<small>共 {numberText(total)} 件</small>{/if}
      </div>
    </div>
    {#key data.works}
      <Feed
        bind:this={feed}
        initial={data.works}
        route="user/illusts"
        params={{ id: data.id }}
        priority={!details.background_image_url}
      />
    {/key}
  {:else}<h1 class="sr-only">画师主页</h1>
    <Empty reason={data.profile.error} home />{/if}
</div>

<style>
  .cover {
    margin-top: 22px;
    height: clamp(135px, 19vw, 320px);
    border-radius: var(--a-radius-lg);
    overflow: hidden;
    background: var(--soft);
    box-shadow: var(--cover-shadow);
  }
  section {
    padding: 36px 0 25px;
    border-bottom: 1px solid var(--line);
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 18px;
    flex-wrap: wrap;
  }
  .avatar {
    border-radius: 50%;
    overflow: hidden;
    box-shadow: var(--card-shadow);
    border: 4px solid var(--bg);
  }
  .about {
    flex: 1;
    min-width: 180px;
    overflow-wrap: anywhere;
  }
  .overlap {
    padding-top: 14px;
    position: relative;
  }
  .overlap .avatar {
    margin: -52px 0 0 22px;
  }
  .about .actions {
    margin-top: 5px;
    font-size: 14px;
  }
  .external {
    gap: 18px;
  }
  @media (max-width: 680px) {
    .cover {
      margin-top: 14px;
    }
    .identity {
      gap: 12px;
    }
    .overlap .avatar {
      margin-left: 4px;
    }
    .avatar {
      max-width: 78px;
      border-width: 3px;
    }
    .avatar :global(span) {
      max-width: 72px;
    }
    .about .actions {
      font-size: 12px;
    }
    .external {
      width: 100%;
    }
  }
</style>
