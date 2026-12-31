<script lang="ts">
  import Chevron from '@lucide/svelte/icons/chevron-right';
  import { context } from '#lib/client/site.svelte.ts';
  import { HISTORY_LIMIT } from '#lib/library.ts';
  import PolicyPage from '#lib/ui/PolicyPage.svelte';

  const app = context();
</script>

<PolicyPage
  current="privacy"
  summary="未登录时，收藏和历史只保存在当前浏览器。登录 Pixiviz 后，账号记录会跨设备同步。"
>
  <section>
    <h2>本机记录</h2>
    <p>
      浏览器会保存你的偏好设置、收藏夹和最近 {HISTORY_LIMIT} 条浏览记录，也可能缓存应用资源和部分缩略图，方便离线查看。
    </p>
    <p>共用设备上的其他人也能查看这些记录。用完请退出账号，必要时清除本站数据。</p>
  </section>
  <section>
    <h2>账号与同步</h2>
    <p>
      本站向你的邮箱发送一次性验证码，用 Cookie
      保持登录状态。服务器会保存邮箱地址，以及会话和设备凭据的摘要。访客记录与账号记录分开保存，只有你确认导入后才会合并。
    </p>
    <p>
      浏览器会先加密账号里的收藏和历史，再上传到本站。服务器保存加密副本和受保护的同步密钥，因此本站可以恢复这些记录。
    </p>
    <p>
      为避免离线设备把已删除的记录传回来，账号副本还会保留作品编号、删除时间和相关收藏夹名称。这些标记随账号记录一起加密，不会写入导出的备份。清空账号记录会一并移除这些标记。
    </p>
  </section>
  <section>
    <h2>浏览与搜索</h2>
    <p>
      浏览作品、输入搜索词获取联想建议或下载图片时，你连接的服务节点会收到请求所需的作品编号、图片路径或关键词，并能看到请求来源的
      IP 地址。节点会按需向作品来源平台请求内容。
    </p>
    <p>
      为在上游服务中断时提供作品信息，本站可按作品编号保存公开的作品资料和榜单、推荐顺序。作品库不保存访问者身份、搜索词或图片文件。
    </p>
    <p>你可以在「设置 → 服务节点」中更换节点。账号与同步请求始终发往本站。</p>
  </section>
  <section>
    <h2>内容审核</h2>
    <p>
      本站会过滤成人分级、政治敏感和带有风险标签的内容。启用智能审核的节点还会将作品和画师的公开文字、联想结果及抽检的搜索词交给
      OpenRouter 分类。
    </p>
    <p>
      节点使用定期更换的标识统计近期风险，风险较高时会增加抽检频率。提交审核时不会附带你的账号、IP
      地址、收藏或浏览历史。请避免在搜索词中填写个人信息。
    </p>
  </section>
  <section>
    <h2>旧版记录迁移</h2>
    <p>
      旧版 Pixland 没有绑定邮箱。只有你选择从 Pixland
      读取记录时，浏览器才会向旧服务发送查找标识和本站的来源地址。旧密码只在本机使用。预览后，你可以分别选择要合并的收藏和历史。
    </p>
  </section>
  <section>
    <h2>备份与删除</h2>
    <p>
      在「设置 → 数据管理」中，你可以导出当前记录、清空本机访客记录，或登录后清空账号记录、注销账号。导出的
      JSON 文件包含明文收藏和历史，请妥善保管。
    </p>
    <p>其他设备需要联网同步才能更新。注销账号不会删除本机访客记录、已下载的文件或旧版 Pixland 上的记录。</p>
    <button class="link" onclick={() => (app.panel = 'data')}>
      打开数据管理<Chevron size={16} aria-hidden="true" />
    </button>
  </section>
</PolicyPage>
