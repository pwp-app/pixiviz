<p align="center">
  <a href="https://pixiviz.xyz/"><img src="static/icons/android-chrome-512x512.png" width="100" alt="Pixiviz" /></a>
</p>

<h1 align="center">Pixiviz</h1>

<p align="center">
  <strong>从一幅喜欢的画，发现画师和更多作品。</strong>
</p>

<p align="center">
  <a href="https://pixiviz.xyz/">浏览插画</a> ·
  <a href="https://pixiviz.xyz/rank">今日榜单</a> ·
  <a href="#本机启动">本机启动</a> ·
  <a href="docs/deployment.md">自部署</a> ·
  <a href="docs/migration.md#旧数据">迁移收藏</a>
</p>

<p align="center">
  <a href="https://github.com/pwp-app/pixiviz/actions/workflows/verify.yml"><img src="https://github.com/pwp-app/pixiviz/actions/workflows/verify.yml/badge.svg?branch=master" alt="持续集成检查" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-994966" alt="Apache License 2.0" /></a>
</p>

Pixiviz 是一个开源、非商业的插画浏览与收藏项目。你可以直接在浏览器里看画，把喜欢的作品分组收藏，也可以将它安装到手机主屏幕，随时回到上次看到的地方。

| 想做什么   | 从这里开始                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 发现作品   | 从[今日热门](https://pixiviz.xyz/)切换到[本周](https://pixiviz.xyz/?mode=week)或[本月](https://pixiviz.xyz/?mode=month)，也可以按日期回看榜单。 |
| 找到画师   | 搜索作品、标签或画师，点开作品下的署名查看画师主页。返回列表时保留浏览位置。                                                                    |
| 细看与分享 | 翻阅多页作品、播放动图、导出 GIF，或用二维码分享。作品和画师链接有各自的预览卡片。                                                              |
| 留住收藏   | 无需登录就能在本机收藏。验证邮箱后可跨设备同步收藏夹和历史，离线时也能打开已保存的记录。                                                        |

## 本机启动

使用 [`.node-version`](.node-version) 指定的 Node.js 版本及配套的 npm。在仓库根目录运行以下命令。

```sh
npm ci
npm run setup:local
npm run dev
```

打开终端显示的本机地址。初始化脚本会创建本地 D1 表，并在缺少 `.dev.vars` 时生成开发配置。项目已包含界面组件、目录客户端和预编译过滤器。浏览在线作品需要连接上游服务，本地登录邮件可在开发模拟器中查看。

> [!TIP]
> 想试试安装和离线浏览？运行 `npm run preview`，联网打开收藏夹后，再断网回到该页面。部署前请重新构建正式版本。

## 从旧版迁移

在原来的浏览器中打开旧站所用的域名，先检查本机记录。迁移 Pixland 记录时，在登录面板选择“迁移旧版 Pixland 记录”，验证接收记录的邮箱，再按提示预览收藏夹。浏览历史默认不勾选。等到显示“已同步到邮箱账号”后再切换设备。

已有新版 JSON 备份时，打开“设置 → 导入与备份”。如果不确定某个操作会影响哪些设备，请先读[迁移指南](docs/migration.md#旧数据)和[数据删除范围](docs/migration.md#数据管理)。

## 自部署

完整网站使用 SvelteKit、Svelte、Cloudflare Workers 和 D1。默认可以从一个站点开始，API 和图片代理也可以独立部署。账号同步副本经过加密，站点持有恢复所需的主密钥。部署者需要一并保护密钥和数据库备份。

| 指南                                   | 内容                                            |
| -------------------------------------- | ----------------------------------------------- |
| [部署网站](docs/deployment.md)         | 创建数据库、配置邮箱登录、绑定域名和上线验收    |
| [配置独立节点](docs/node-migration.md) | 接入 API 和图片服务、验证站点回源及迁移节点     |
| [内容安全](docs/moderation.md)         | 公开接口、上游授权、Rust 过滤器和可选的模型审核 |
| [存储与成本](docs/storage.md)          | D1、可选 R2 归档、缓存和容量估算                |
| [目录与数据](docs/migration.md)        | 发布站点设置、迁移域名、同步和恢复收藏          |

## 开发与验证

```sh
npm run check
npm test
npm run build:services
npm run test:cloudflare
```

[Cloudflare 验收](docs/deployment.md#验收)使用本地运行时、临时数据库和模拟上游。浏览器测试覆盖桌面 Chromium、Firefox 和移动 WebKit。

```sh
npx playwright install chromium firefox webkit
npm run test:e2e
```

<details>
<summary>性能测试、上游连通性与依赖更新</summary>

- `npm run bench:site` 在本机比较冷、热缓存的首屏耗时、脚本大小和图片请求数。需要先安装 Chromium。
- `npm run smoke -- --api http://127.0.0.1:5173 --site --id 12345678` 会访问真实上游。请替换端口和作品编号，选择确认公开且适合全年龄浏览的作品。
- 同级检出 AnyUI 或 JinDan 后，可用 `npm run sync:ui` 或 `npm run sync:jindan` 更新本地快照。追加 `-- --check` 只检查差异。
- 更新词库请按[过滤器构建步骤](docs/moderation.md#更新词库)重新生成 WebAssembly 和策略版本。

</details>

## 贡献与许可

请向 `dev` 分支提交 Pull Request。报告问题时请隐去账号、凭据、私人记录和部署信息。

代码采用 [Apache License 2.0](LICENSE)。项目依赖与词库见[第三方许可](static/notices.txt)。作品权利归原作者，请尊重画师的授权范围和使用条款。
