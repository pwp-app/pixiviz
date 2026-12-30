<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up-right';
  import PolicyPage from '#lib/ui/PolicyPage.svelte';
</script>

<PolicyPage
  current="tos"
  summary="Pixiviz 是独立运营的非商业项目，与作品来源平台无隶属关系。本条款适用于本站提供的服务。"
>
  <section>
    <h2>作品版权与授权</h2>
    <p>本站展示的作品来自第三方插画平台，版权归原作者或其他权利人所有。作品详情页提供原作链接。</p>
    <p>收藏或下载作品不会授予你转载、改编或商用的权利。请遵守作者的使用要求，分享时优先提供原作链接。</p>
    <p>使用来源平台的内容和服务时，请遵守该平台的规定。</p>
    <a
      class="link"
      href="https://policies.pixiv.net/"
      target="_blank"
      rel="noreferrer"
      referrerpolicy="no-referrer"
    >
      来源平台使用条款<ArrowUp size={16} aria-hidden="true" /><span class="sr-only">（在新标签页打开）</span>
    </a>
  </section>
  <section>
    <h2>合理使用</h2>
    <p>
      请勿绕过内容过滤、访问权限或请求频率限制，也请勿通过批量抓取、重复下载等方式干扰本站、服务节点或来源平台的正常运行。
    </p>
  </section>
  <section>
    <h2>账号与同步</h2>
    <p>
      Pixiviz
      账号与来源平台的账号相互独立。请使用自己的邮箱登录，妥善保管验证码，只导入你有权访问的记录。本站不会要求你提供来源平台的密码。
    </p>
    <p>未登录也可以收藏作品。更换设备或清除浏览器数据前，请先确认同步已完成，或导出备份。</p>
  </section>
  <section>
    <h2>服务可用性</h2>
    <p>
      作者删除作品或更改公开范围后，收藏夹中的原作可能无法再打开。站点维护、内容审核、网络状况和来源平台的服务变化也可能影响搜索、图片加载和下载。
    </p>
  </section>
</PolicyPage>
