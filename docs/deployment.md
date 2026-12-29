# 部署 Pixiviz

完整网站用 SvelteKit 和 Cloudflare Workers。API、图片代理都能在站内运行，也能各自发布到独立 Worker 或 Docker。浏览器始终在站点原域名访问账号服务，切换数据节点不会转发登录凭据。

| 入口      | 提供的路由                                                                       | 持久化                                       |
| --------- | -------------------------------------------------------------------------------- | -------------------------------------------- |
| SvelteKit | 页面、PWA、`/jdc`、`/admin`、`/announcements`、`/account/*`、`/v1/*`、`/image/*` | D1，可选 R2、邮件绑定                        |
| API       | `/v1/*`                                                                          | Worker 绑定 D1，Docker 写 SQLite 卷          |
| 图片代理  | `/image/*`                                                                       | 只缓存有限的公开预览，无数据库和 Pixiv Token |

[SvelteKit 的 CSP 配置](https://svelte.dev/docs/kit/@sveltejs-kit-vite#Config-csp) 为服务端渲染的 HTML 及启动脚本生成一次性 nonce。Worker 和脚本来源限本站，使用 [wasm-unsafe-eval](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src) 仅允许编译内容过滤模块所需的 WebAssembly。自定义 CDN 时保留站点下的静态资源路径，禁止代理修改 CSP 或将不同响应的 HTML 和响应头混合缓存。

## 开发

建议按 `.node-version` 使用 Node.js 26 LTS。Cloudflare 的[构建镜像](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)支持用此文件指定 Node.js 版本。项目也在 Node.js 22.19 和 24.22 上验证过安装与构建。使用精简 Linux 镜像做构建或本地验收时，请先安装系统根证书包（Debian 上为 `ca-certificates`），否则 workerd 无法初始化 TLS。`npm ci` 后运行 `npm run setup:local` 和 `npm run dev`。本机模拟器的开发与测试数据库使用不同 ID。`npm run preview` 先迁移本机数据库并重新打包，可测试 PWA 和完整 Worker。预览和测试构建会替换预构建目录，正式部署前请重新执行 `npm run build`。`npm run db:local` 可单独应用开发迁移，`npm run db:query -- --sql "SELECT revision FROM site_config"` 用 Wrangler 查询同一份本地数据。

`.dev.vars` 仅供本机使用，首次设置会生成一次随机认证密钥。`npm run setup:local` 会保留已有文件。若要在全新环境测试邮件登录，请先允许此命令生成文件，再按 `.dev.vars.example` 增补选项。`npm run test:e2e` 会生成隔离的测试邮件并在结束后清理。请勿把开发邮件、凭据、数据库或模拟器目录提交到仓库。

## 一体版 Cloudflare

本项目使用 [SvelteKit Cloudflare 适配器](https://svelte.dev/docs/kit/adapter-cloudflare) 和 [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/)。`cloudflare.config.ts` 决定构建时的绑定。先建立数据库并应用迁移，再引入流量。命令中的 `PIXIVIZ_DB_ID` 要填刚创建的真实 D1 ID，切勿使用本机模拟 ID。

```sh
npm ci
npx cf auth login
npx cf d1 create --name pixiviz
export PIXIVIZ_DB_ID='<D1 database ID>'
npx cf d1 migrations list "$PIXIVIZ_DB_ID"
npx cf d1 migrations apply "$PIXIVIZ_DB_ID"
npm run build
npx cf deploy --dry-run --prebuilt
```

以上 D1 命令默认使用远程数据库，只有部署步骤为预检。确认项目名、资源、域名和部署目标后执行 `npx cf deploy --prebuilt`。已有数据库升级前先做备份，按序应用新增的 [D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)。自定义域名在 Workers 的 Domains & Routes 配置，使用同一 Worker 处理所有路径。不要让额外的 CDN 规则强制缓存 HTML、搜索、账号或配置请求。

### 邮箱登录

1. 在 [Cloudflare Email Service](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/) 设置并验证发信域名。公开注册需要支持向任意收件人发送邮件的付费方案。免费方案仅适合已验证收件人的测试，参见[发送限制](https://developers.cloudflare.com/email-service/platform/limits/)。
2. 在生产密钥管理器中生成 32 个随机字节，Base64 编码为 `AUTH_SECRET`。使用受保护的生产文件 `.secrets/production.env` 或平台密钥注入，确保该文件只有部署账号可读。开发环境和生产环境应使用独立密钥。`AUTH_SECRET` 丢失会使已有密文无法恢复。
3. 构建前设置 `PIXIVIZ_MAIL_FROM` 为已验证的发件地址。配置会启用 `EMAIL` 发送绑定，声明 `AUTH_SECRET` 并设置 `EMAIL_FROM`。无需部署额外的收信转发器。没有发件地址时，网站保留本机收藏和历史功能。

```sh
export PIXIVIZ_MAIL_FROM='login@example.org'
npm run build
npx cf deploy --prebuilt --dry-run
npx cf deploy --prebuilt --secrets-file .secrets/production.env
```

最后一行会真正发布。CLI 的预检可以检查打包和资源绑定，实际发信仍需在有权限的账号与域名上验收。不要将 `.dev.vars` 用于生产部署。登录和轮换细节见[账号迁移](migration.md#邮箱账号与同步)。

### 公告管理

在完整站点的 D1 上按序应用到 `0008_accounts_notices.sql`。先用准备管理站点的邮箱完成一次登录。新账号的 `role` 默认为 `user`，只有数据库操作员可以更改。将下面的示例邮箱替换为实际已验证、规范化为小写的地址，在目标 D1 控制台执行并确认恰好返回一个账号。

```sql
UPDATE accounts SET role = 'admin'
WHERE email = 'editor@example.org'
RETURNING id, role;
```

刷新或手动同步后，管理员可从“设置 → 管理面板”或“我的账号 → 管理面板”打开 `/admin`。将上面的 `'admin'` 换为 `'user'` 可撤权。每次读写都检查当前会话、设备和数据库角色。更改角色无需重新部署，也不要在 Jindan 公共目录里列出管理员邮箱。

- 可保存草稿、发布、修改、设定有效期、下架和删除。最多保留 50 条，`GET /announcements` 只返回最近更新的 10 条已发布且未过期的公告。正文按纯文本显示。操作遇到版本冲突时，先复制尚未保存的文字，再刷新列表确认其他人的改动。
- 页面启动及恢复联网时尝试检查，前台约每三分钟更新一次。后台暂停检查，回到前台时若已过期则补查。铃铛显示未读标记，展开单条或选择全部已读后保存在当前浏览器。公告修改后重新提示。读者也可在“设置 → 站点公告”手动刷新。
- 旧的 `settings.announcements` 仍可用于随域名配置发布的静态提示，在目录中维护。管理面板只写公告表，不改变 `/jdc` 版本。禁止强制缓存 `/admin` 和 `/account/*`，公告接口支持 ETag 条件请求。独立 API 和图片代理均不包含管理接口。

### 可选配置

非敏感选项由 `PIXIVIZ_` 前缀的构建环境变量传入。例如 `PIXIVIZ_PIXIV_MODE=web` 生成 `PIXIV_MODE` 绑定。修改后重新构建。各独立服务与本机 `.dev.vars` 使用不带前缀的运行时名称。

| 运行时名称                                                                   | 说明                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `API_STORAGE`                                                                | 默认 `d1`。`off` 关闭快照和推荐。`r2` 为完整 Worker 增加私有 `ARCHIVE` 桶 `pixiviz-api`，保留 D1 推荐索引。参见[费用比较](storage.md) |
| `RECOMMENDATIONS`                                                            | `off` 停用推荐及本地画师搜索，仍可保留 API 快照                                                                                       |
| `PIXIV_MODE`、`PIXIV_USER_AGENT`                                             | 默认为 `auto`。授权来源与可用性见 [API 说明](moderation.md)                                                                           |
| `DECISION_MODE`、`DECISION_MODEL`、`DECISION_SAMPLE`、`DECISION_DAILY_LIMIT` | OpenRouter 开关、模型、低风险抽样比例和每日调用次数上限                                                                               |
| `SEARCH_DISABLED`                                                            | `1` 暂停作品搜索、画师搜索和联想                                                                                                      |
| `ALLOWED_ORIGINS`                                                            | API 和图片的浏览器跨域策略，默认 `*`，可配置逗号分隔的完整站点来源。生产建议显式指定站点                                              |
| `JINDAN_MIRRORS`                                                             | 已授权的 HTTPS 配置镜像来源，以逗号分隔                                                                                               |
| `PUBLIC_DIRECTORY`                                                           | D1 无活动版本时采用的公开 JSON，优先用 `/jdc` 动态发布                                                                                |
| `SPONSOR_API`                                                                | 可选的 HTTPS 发电服务根路径，兼容 `/current` 和 `/allSponsors`。还需在目录里打开 `settings.sponsor`                                   |

敏感选项的**名称**填入 `PIXIVIZ_SECRETS`，内容经平台密钥管理或部署时 `--secrets-file` 提供。发信启用时 `AUTH_SECRET` 已自动声明。例如要启用模型和隔离风险计数，先设置 `PIXIVIZ_SECRETS=OPENROUTER_API_KEY,RISK_HASH_KEY`，再重新构建和上传对应生产密钥。不要将任何秘密写入公开配置、源文件或客户端环境。

## 只部署 Worker

`deploy/wrangler.api.jsonc` 和 `deploy/wrangler.image.jsonc` 是互相独立的入口。API 模式只需要文件名以 `_pixiv.sql` 结尾的迁移。先创建名为 `pixiviz-api` 的独立 D1，将返回的 ID 填入 API 配置中的 `d1_databases[0].database_id`，然后在仓库根目录操作。只部署图片时直接执行图片命令即可。

```sh
npx wrangler d1 create pixiviz-api
npx wrangler d1 migrations apply pixiviz-api -c deploy/wrangler.api.jsonc --remote
npx wrangler deploy -c deploy/wrangler.api.jsonc --dry-run
npx wrangler deploy -c deploy/wrangler.image.jsonc --dry-run
```

正式发布时去掉相应的 `--dry-run`。非敏感设置填入各自配置中的 `vars`，敏感设置通过 Worker Secrets 注入。API 的 R2 模式还需自行在配置中加入 `ARCHIVE` 的 R2 绑定。图片 Worker 没有数据库、OAuth、OpenRouter 或 Web UI 依赖。

本地测试可用 `npx wrangler d1 migrations apply pixiviz-api -c deploy/wrangler.api.jsonc --local`，再分别运行 `npx wrangler dev -c deploy/wrangler.api.jsonc --port 5425 --inspector-port 9315` 与 `npx wrangler dev -c deploy/wrangler.image.jsonc --port 5426 --inspector-port 9316`。不要在开发命令中指定远程绑定。

## 独立 Docker 与自动证书

安装 Docker 和 Compose，将域名 DNS 指到主机，放行 TCP 80 和 443。HTTP/3 还需要 UDP 443。将 `.env.example` 复制为 `.env`，只填写 `DOMAIN`，例如 `gallery.example.org`。域名不带协议或路径。以下三种模式任选一种，分别占用相同的端口。

```sh
# 一个域名，两个服务
docker compose up -d --build

# 只启动 API
docker compose -f compose.api.yaml up -d --build

# 只启动图片代理
docker compose -f compose.image.yaml up -d --build
```

[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) 负责证书申请、续期及 HTTP 跳转。保留 `certificates` 和 `caddy-config` 卷。`DOMAIN=localhost` 可测试本地证书，公网证书需要 ACME 验证成功。应用容器没有直接发布端口。`TRUST_CADDY=1` 只应在应用仅能被可信反向代理访问时启用。

API 卷 `api-data` 的 `/data/api.sqlite` 保存授权、审核和公开缓存。配置刷新凭据且未提供 `TOKEN_ENCRYPTION_KEY` 时，服务会在该卷创建权限受限的 `oauth.key`。建议生产环境通过独立密钥注入。备份时停写或使用 SQLite 一致性备份，并保护密钥。Docker 默认使用与 D1 相同的 SQLite 逻辑，支持 `d1` 和 `off` 两种存储值。镜像构建阶段打包，运行时只有对应的 Node 入口、Node 运行环境与许可文件。

## 验收

使用下面两组配置分别验证带邮件的 R2 站点和默认 D1 站点。在没有设置生产环境变量的终端运行。两次都会覆盖预构建目录，发布时请重新加载目标环境变量并执行 `npm run build`。

```sh
npm ci
npm run check
npm test
PIXIVIZ_API_STORAGE=r2 PIXIVIZ_MAIL_FROM=login@example.org npm run test:cloudflare
npm run test:cloudflare
```

`test:cloudflare` 先构建 SvelteKit 并执行部署预检，再用 Wrangler 生成两个独立 Worker 的部署包。测试在 [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/get-started/) 中启动这三份产物，加载预编译的审核模块和临时数据库，检查资源绑定、筛选结果、D1 或 R2 持久化、图片 Cache API 命中、模拟邮件、SSR、PWA 资源和独立路由边界。上游由测试提供，测试不会发布、修改生产数据库或寄出邮件。真实发信、域名和公网回源需要在目标环境另行验收。

一体版、API 和图片 Worker 使用同一[兼容日期](https://developers.cloudflare.com/workers/configuration/compatibility-dates/)。升级 Wrangler 时对齐本地 workerd 支持的日期，同时更新 `cloudflare.config.ts`、两个 `deploy/wrangler.*.jsonc` 和 `scripts/local-d1.mjs`。更新安装脚本依赖后，使用 npm 12 的 `npm install-scripts ls` 检查版本并复核 `package.json` 中的授权。同步核对 `Dockerfile` 的 Node.js 镜像和 esbuild 版本。CI 在干净安装后运行 `npm audit --audit-level=high`，高危及以上告警将使检查失败。

按 [Workers 平台限制](https://developers.cloudflare.com/workers/platform/limits/) 核对未压缩的 Worker 代码大小（64 MiB）、单个静态文件（25 MiB）和免费版静态文件数（20,000 个）。运行时 CPU、内存及请求数量仍受套餐限制。上线前应在实际套餐查看首页 SSR、搜索和批量审核的 CPU 时间与错误率。

- API 健康检查为 `GET /v1/ping`，图片代理为 `GET /image/health`。
- `npm run smoke -- --api https://gallery.example.org` 通过真实公开接口检查读取、拦截、图片和推荐。两个服务位于不同域名时加 `--images https://img.example.org --split`，还会断言互相的路由返回 404。此命令会访问上游，若站点启用了模型也会消耗审核额度。
- 用 `npm run build:services` 查看独立构建，`dist/*.inputs.json` 记录入口依赖。构建脚本会在图片服务引入 Pixiv API 或数据库，或 API 引入图片服务时失败。
