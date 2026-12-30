<script lang="ts">
  import type { PageProps } from './$types';
  import { context } from '#lib/client/site.svelte.ts';
  import Empty from '#lib/ui/Empty.svelte';
  import Seo from '#lib/ui/Seo.svelte';
  import Heart from '@lucide/svelte/icons/heart';
  let { data }: PageProps = $props();
  const app = context();
</script>

<Seo
  card={data.all ? 'supporters' : 'sponsor'}
  title={(data.all ? '全部' : '本月') + '发电名录'}
  description={!data.enabled
    ? '本站暂未开放发电名录。'
    : '感谢支持 Pixiviz 的每一位发电员。查看' + (data.all ? '历年' : '本月') + '支持者名单和累计发电量。'}
  path={data.all ? '/sponsor?all=1' : '/sponsor'}
/>
<div class="wrap">
  <div class="heading">
    <h1>发电名录</h1>
    {#if app.settings.donation}<a
        class="btn primary"
        rel="noreferrer"
        target="_blank"
        href={app.settings.donation}
      >
        <Heart size={16} />支持本站
      </a>{/if}
  </div>
  {#if data.info}
    <section class="metrics">
      {#each ['上月', '本月', '累计'] as label, index (index)}
        <div>
          <p>{label}发电</p>
          <strong>{data.info.amounts[index].toFixed(2)}</strong> kWh
        </div>
      {/each}
    </section>
    <div class="heading">
      <div class="seg">
        <a href="/sponsor" aria-current={!data.all ? 'page' : undefined}>本月</a>
        <a href="/sponsor?all=1" aria-current={data.all ? 'page' : undefined}>全部</a>
      </div>
      {#if data.info.timestamp}<small class="muted">更新于 {data.info.timestamp}</small>{/if}
    </div>
    <ul>
      {#each data.info.list as sponsor, i (i)}
        <li class={{ top: !data.all && sponsor.value >= 50 }}>
          {#if sponsor.avatar}
            {#key sponsor.avatar}
              <img
                class="fade"
                src={sponsor.avatar}
                alt=""
                referrerpolicy="no-referrer"
                width="45"
                height="45"
                loading="lazy"
              />
            {/key}
          {/if}
          <div class="ellipsis">
            <strong>{sponsor.name}</strong>
            <p class="help">{sponsor.value} kWh</p>
          </div>
        </li>
      {:else}<li>暂无记录</li>{/each}
    </ul>
  {:else if data.enabled}
    <Empty title="名录暂时不可用" reason="unavailable" />
  {:else}<Empty title="暂未开放发电名录" home />{/if}
</div>

<style>
  .metrics {
    display: flex;
    justify-content: space-around;
    border-radius: var(--a-radius-lg);
    background: var(--surface);
    box-shadow: var(--card-shadow);
    padding: 24px 8px;
    color: var(--muted);
    font-size: 14px;
    gap: 10px;
    flex-wrap: wrap;
  }
  .metrics strong {
    font-size: clamp(18px, 2.4vw, 35px);
    color: var(--text);
  }
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    list-style: none;
    gap: 16px;
    padding: 0;
  }
  li {
    display: flex;
    gap: 14px;
    align-items: center;
    padding: 12px;
    border-radius: var(--a-radius);
    background: var(--surface);
    box-shadow: var(--control-shadow);
  }
  .top {
    color: var(--accent);
    background: var(--tint);
  }
  img {
    border-radius: 50%;
    box-shadow: var(--edge-shadow);
  }
</style>
