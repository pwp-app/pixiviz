<script lang="ts">
  import PolicyPage from '#lib/ui/PolicyPage.svelte';
  import { siteDescription } from '#lib/seo.ts';
</script>

<PolicyPage current="about" summary={siteDescription}>
  <section>
    <h2>怎样看往期榜单？</h2>
    <p>
      打开<a href="/rank">插画日榜</a>、<a href="/rank?mode=week">周榜</a>或<a href="/rank?mode=month">
        月榜
      </a>，点击日期选择想回看的那一天。想认识新画师，可以从<a href="/rank?mode=week_rookie">
        新人周榜
      </a>开始。
    </p>
    <p>
      榜单日期可能早于今天。部分作品因公开范围变化或内容过滤而不再展示，所以名次可能不连续。查看排名时，请以作品卡片上的数字为准。
    </p>
  </section>
  <section>
    <h2>怎么找回一幅画？</h2>
    <p>
      记得标题或标签时，在搜索框选择「作品」并输入关键词。知道作者时，切换到「画师」，输入画师名称或数字
      ID。你也可以直接粘贴原作或画师主页链接。
    </p>
  </section>
  <section>
    <h2>收藏需要登录吗？</h2>
    <p>
      不用。未登录时，收藏和浏览历史只保存在当前浏览器。想在多台设备上查看，可以用邮箱登录，并选择将本机记录导入账号。
    </p>
  </section>
  <section>
    <h2>如何注明出处？</h2>
    <p>
      打开作品详情，点击「原作」即可查看来源页面。分享时请附上作品名、画师署名和原作链接。转载、改编或商用前，请先确认作者的授权要求。
    </p>
    <a class="link" href="/tos">查看服务条款</a>
  </section>
</PolicyPage>

<style>
  p a {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
</style>
