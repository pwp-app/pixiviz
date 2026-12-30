# Pixiviz

一个浏览、搜索和收藏公开 Pixiv 插画的非商业项目。首页从最新榜单和相关作品里选图，保留无限瀑布流、悬浮导航和图片贴顶的详情页。页面滚动后，右下角会显示“回到顶部”。支持多页作品、动图播放和 GIF 导出、原图及 ZIP 下载、分享二维码和移动端收藏。

应用由 SvelteKit 3、Svelte 5、AnyUI 和 Cloudflare Workers 组成。`core/` 提供一套接口、图片代理和 Rust 内容过滤器。默认使用 D1 保存账号、审核后的 API 快照及推荐索引。有独立域名或传统主机时，可以只运行 API、只运行图片代理，或用 Caddy 在一个域名下同时运行两者。

瀑布流在服务端根据画幅计算各列的位置，返回列表时通过 [SvelteKit 快照](https://svelte.dev/docs/kit/snapshots) 恢复已加载内容。明暗主题各自定义阴影。支持 [CSS corner-shape](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/corner-shape) 的浏览器会为按钮使用连续曲线，其他浏览器保留圆角，按键焦点环不会被裁切。

## 在本机启动

建议使用 Node.js 26 LTS 和 npm 12，具体版本见 `.node-version` 和 `package.json`。`vendor/` 包含本项目使用的 AnyUI 组件和 JinDan 目录客户端，`core/safety/filter.wasm` 已编译。独立克隆即可运行。

```sh
npm ci
npm run setup:local
npm run dev
```

用终端显示的 localhost 地址打开。首次初始化会创建本机专用的 `.dev.vars` 并迁移本地 D1，已有文件保持不变。默认走公开 Web 接口。浏览在线作品需能连接 Pixiv，公开接口可能限流或调整。邮箱验证码由本地模拟器接收，开发时可在 Cloudflare 本地工具或模拟器的邮件输出中查看。

| 想做的事                                      | 入口                                                        |
| --------------------------------------------- | ----------------------------------------------------------- |
| 部署完整网站、邮件登录、独立 Worker 或 Docker | [部署说明](docs/deployment.md)                              |
| 配置图片转码、LRU 和节点缓存规则              | [公开接口和图片缓存](docs/deployment.md#公开接口和图片缓存) |
| 了解费用、持久化边界和相关推荐                | [D1 与 R2 成本](docs/storage.md)                            |
| 管理 Pixiv 授权、敏感词、模型抽检和审核预算   | [API 与内容安全](docs/moderation.md)                        |
| 发布站点配置、更换域名、迁移旧收藏            | [配置与迁移](docs/migration.md)                             |

## 从老版本升级

保留原来的 `/pic/:id`、`/artist/:id`、`/rank`、`/search/:keyword`、`/usearch/:keyword`、`/history` 和 `/collection` 等入口。首次在原域名打开时会只读导入旧版 Level.js 数据到本机游客记录。

旧版 Pixland 没有绑定邮箱。在登录面板选择“迁移旧版 Pixland 记录”，验证接收记录的邮箱后，原浏览器里有效的旧登录状态会直接进入预览。也可以输入原用户名和密码，或从“设置 → 导入与备份”选择本机记录。备份文件只支持新版 Pixiviz 导出的 JSON。预览后分别确认收藏和历史，历史默认不选。详见[旧数据迁移](docs/migration.md#旧数据)。

未登录时仍可收藏。同步采用按账号加密的收藏与历史副本，借助服务端保管的主密钥在新设备恢复。请妥善保管生产密钥和 D1 备份。

“设置 → 数据管理”提供清空账号记录、注销账号、清空本机访客记录三个独立操作。详见[删除范围](docs/migration.md#数据管理)。

应用数据库迁移后，在 D1 将指定账号的 `role` 设为 `admin` 即可显示[公告管理面板](docs/deployment.md#公告管理)。读者在导航栏点铃铛查看，站点在前台每三分钟检查新公告。

## 开发和验证

```sh
npm run check
npm test
npm run test:cloudflare
npm run build:services
npx playwright install chromium firefox webkit
npm run test:e2e
```

`npm run test:cloudflare` 会构建站点、预检一体版和独立 Worker，并在本地 workerd 上运行生成的部署包。测试使用临时 D1、按配置启用的本地 R2 和模拟上游，无需连接生产资源。详见[Cloudflare 验收](docs/deployment.md#验收)。

安装 Chromium 后可运行 `npm run bench:site`。它在本地 workerd 和临时 D1 上对比空缓存与热缓存，使用 50 幅榜单、30 幅推荐和固定的模拟网络延迟，分别统计首页首包、热缓存请求耗时、首屏脚本字节与图片请求数。测试在 390 和 1360 像素宽度下用占位图片统计请求，关闭了 Service Worker。耗时包含本机进程通信与存储读写，不能据此推算生产 CPU 账单。

运行 `npm run preview` 可使用开发数据库体验安装和离线功能。该命令会创建单独模式的预览构建，部署前须重新运行 `npm run build`。浏览器测试使用单独的本地 D1、模拟邮件、桌面 Chromium、Firefox 和移动 WebKit。测试会等待真实的验证码重发间隔。公开上游探测为单独的可选步骤，确保开发服务已启动后运行 `npm run smoke -- --api http://127.0.0.1:5173`。将端口换成实际端口。

同级检出 `../anyui` 和 `../jindan` 后，运行 `npm run sync:ui` 或 `npm run sync:jindan` 更新本地快照。追加 `-- --check` 可只做差异检查。词库更新流程见[过滤器构建](docs/moderation.md#更新词库)。

贡献请面向 `dev` 分支提交 Pull Request。项目采用 [Apache License 2.0](LICENSE)，组件和词库各自的声明见 [第三方许可](static/notices.txt)。作品权利归原作者，请尊重作者意愿及上游使用条款。
