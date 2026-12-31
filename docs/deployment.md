# 部署 Pixiviz

完整网站用 SvelteKit 和 Cloudflare Workers。API、图片代理都能在站内运行，也能各自发布到独立 Worker 或 Docker。浏览器始终在站点原域名访问账号服务，切换数据节点不会转发登录凭据。

| 入口      | 提供的路由                                                                       | 持久化                                    |
| --------- | -------------------------------------------------------------------------------- | ----------------------------------------- |
| SvelteKit | 页面、PWA、`/jdc`、`/admin`、`/announcements`、`/account/*`、`/v1/*`、`/image/*` | D1，可选 R2、邮件绑定                     |
| API       | `/v1/*`                                                                          | Worker 绑定 D1，Docker 写 SQLite 卷       |
| 图片代理  | `/image/*`                                                                       | 只缓存有限的公开预览，无数据库和 上游凭据 |

[SvelteKit 的 CSP 配置](https://svelte.dev/docs/kit/@sveltejs-kit-vite#Config-csp) 为服务端渲染的 HTML 及启动脚本生成一次性 nonce。Worker 和脚本来源限本站，使用 [wasm-unsafe-eval](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src) 仅允许编译内容过滤模块所需的 WebAssembly。自定义 CDN 时保留站点下的静态资源路径，禁止代理修改 CSP 或将不同响应的 HTML 和响应头混合缓存。

## 开发

建议按 `.node-version` 使用 Node.js 26 LTS。Cloudflare 的[构建镜像](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)支持用此文件指定 Node.js 版本。项目也在 Node.js 22.19 和 24.22 上验证过安装与构建。使用精简 Linux 镜像做构建或本地验收时，请先安装系统根证书包（Debian 上为 `ca-certificates`），否则 workerd 无法初始化 TLS。`npm ci` 后运行 `npm run setup:local` 和 `npm run dev`。本机模拟器的开发与测试数据库使用不同 ID。`npm run preview` 先迁移本机数据库并重新打包，可测试 PWA 和完整 Worker。预览和测试构建会替换预构建目录，正式部署前请重新执行 `npm run build`。`npm run db:local` 可单独应用开发迁移，`npm run db:query -- --sql "SELECT revision FROM site_config"` 用 Wrangler 查询同一份本地数据。

`.dev.vars` 仅供本机使用，首次设置会生成一次随机认证密钥。`npm run setup:local` 会保留已有文件。若要在全新环境测试邮件登录，请先允许此命令生成文件，再按 `.dev.vars.example` 增补选项。`npm run test:e2e` 会生成隔离的测试邮件并在结束后清理。镜像恢复测试还会用本机的 `openssl` 命令生成临时 HTTPS 证书，仅保留在测试进程内。请勿把开发邮件、凭据、数据库或模拟器目录提交到仓库。

## 一体版 Cloudflare

默认只需一个 Worker 和一份 D1 数据库，即可上线访客浏览、站内图片代理、本机收藏和动态目录。公开邮箱登录还需准备发信域名和账号密钥。上游授权、OpenRouter、R2 和独立镜像均可按需启用。

### 准备生产数据库

在仓库根目录通过 [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/) 登录目标账号。首次部署创建 `pixiviz`，已有数据库直接复用。将目标库的 UUID 填入 `PIXIVIZ_DB_ID`，切勿使用本机模拟 ID。

```sh
npm ci
npx cf auth login
# 仅新建环境时执行
npx cf d1 create --name pixiviz
export PIXIVIZ_DB_ID='<D1 database ID>'
npx cf d1 migrations list "$PIXIVIZ_DB_ID"
```

[D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)默认操作远程数据库。已有数据时先备份，确认账号、数据库和待应用文件，再按序应用全部迁移，直到 `list` 不再显示待执行项。全站需要包括账号和公告在内的全部表。

```sh
npx cf d1 migrations apply "$PIXIVIZ_DB_ID"
npx cf d1 migrations list "$PIXIVIZ_DB_ID"
```

### 预检与发布

[SvelteKit Cloudflare 适配器](https://svelte.dev/docs/kit/adapter-cloudflare) 在构建时从 `cloudflare.config.ts` 读取绑定。先配置本次所需的 `PIXIVIZ_*` 变量，再生成预构建目录。每次部署都要重新确认生产库 ID、存储模式、邮件和其他绑定。`--dry-run` 只检查本次产物，无法证明远程库已经迁移或邮件可以送达。

```sh
test -n "$PIXIVIZ_DB_ID" && npm run build && npx cf deploy --prebuilt --dry-run --no-provision
```

确认预检列出的 Worker 为 `pixiviz`，`DB` 指向已迁移的目标库。正式发布无新增密钥的版本使用 `npx cf deploy --prebuilt --no-provision`。也可用 `npm run deploy` 重新构建并执行同样的发布。此命令会切换线上流量。`--no-provision` 关闭 CLI 自动创建资源的行为，避免因遗漏标识而创建空库。首次上传密钥时按照下文的邮件示例发布。

在 Workers 的 Domains & Routes 核对[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。切换前备份原有解析和绑定，确认新站能够读取原有账号数据。多个域名可以共用一个 Worker 和同一份账号库。Cookie、本机记录和已安装的 PWA 按来源隔离，用户在其他域名需要重新登录。旧数据请按[迁移顺序](migration.md#旧站上线顺序)验证。

### 使用已有 Wrangler 登录发布一体站

先运行 `npx wrangler whoami` 核对账号。新环境用 `npx wrangler d1 create pixiviz` 创建数据库，已有数据库直接复用原 ID。示例使用保留域名，部署前请替换为自己控制的域名。需要邮箱登录时，先完成[发信配置](#邮箱登录)。

```sh
export PIXIVIZ_DB_ID='<D1 database ID>'
export PIXIVIZ_DOMAINS='gallery.example.org'
export PIXIVIZ_API_STORAGE='d1'
npm run build:wrangler
config=.cloudflare/output/v1/workers/default/wrangler.json
npx wrangler d1 migrations list DB --remote -c "$config"
# 核对待迁移项，已有数据库先备份
npx wrangler d1 migrations apply DB --remote -c "$config"
npx wrangler deploy -c "$config" --dry-run
```

`build:wrangler` 把适配器的产物转换为 Wrangler 配置，直接装载 JS、WASM 和静态资源。它要求明确指定数据库和自定义域名。任何构建会替换产物目录，修改绑定后需重新运行。已有环境保留现有密钥和可选绑定，构建前在 `PIXIVIZ_SECRETS` 中列出所用的可选密钥名称。首次搭建需要邮件的新环境时按[邮箱登录](#邮箱登录)准备密钥，在首次部署命令中追加 `--secrets-file "$SECRETS_FILE"`。

```sh
# 核对绑定、域名和密钥名称后发布
npx wrangler secret list -c "$config"
npx wrangler deploy -c "$config"
```

- `PIXIVIZ_DOMAINS` 以逗号分隔完整域名，不含协议、路径或通配符。配置后关闭 workers.dev 与版本预览 URL。每次发布都要列出该 Worker 应继续承载的全部域名。
- 规范链接、分享图和站点地图优先使用公开目录的首个 `sites` 地址，其次是 `PIXIVIZ_DOMAINS` 的首个域名，均未设置时使用请求来源。发布后可从 `/robots.txt` 核对 `/sitemap.xml` 地址。
- `/about` 提供站点介绍，`/llms.txt` 列出主要公开页面和榜单。首页和榜单的 HTML 包含公开作品的结构化数据，实际名次可能不连续。发布后从外网检查上述路径是否直接返回正文，并核对 CDN 的爬虫规则是否允许搜索抓取。作品、画师和两类搜索页仍设置 `noindex`。
- 一体站通过 `/og/…png` 生成分享图。随站点部署字体分片和渲染模块。首页精选、榜单、作品和画师分享图会重新读取公开数据和站内预览，请保留响应的 `no-store`，避免下架后继续从边缘缓存返回旧图。
- 使用独立服务时，按[节点接入说明](node-migration.md)核对动态目录与回源设置。升级时保留现有授权状态，避免多个实例同时刷新同一账号。
- 完成[线上验收](#线上验收)，核对首屏、图片下载、离线打开、邮件和账号同步。

### 接入 GitHub 与 Workers Builds

仓库中的 `Verify` 工作流只执行检查。需要随生产分支自动发布时，先完成首次数据库迁移和密钥配置，再将仓库连接到 [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)。在控制台显式填写下列设置，避免默认的 Wrangler 部署命令重复构建或找错入口。

| 设置                          | 值                                                                      |
| ----------------------------- | ----------------------------------------------------------------------- |
| Worker 名称、生产分支、根目录 | `pixiviz`、`master`、仓库根目录                                         |
| Build command                 | `test -n "$PIXIVIZ_DB_ID" && npm run build`                             |
| Deploy command                | `npx cf deploy --prebuilt --no-provision`                               |
| 构建变量                      | 按部署目标提供数据库 ID、域名和可选绑定。`PIXIVIZ_SECRETS` 只列名称     |
| 运行时密钥                    | 在目标 Worker 管理 `AUTH_SECRET` 和其他密钥。`PIXIVIZ_SECRETS` 只填名称 |

后续涉及表结构变更时，先在隔离环境验证新旧版本对迁移的兼容性，再对生产库应用迁移。上述构建命令不会自动执行数据库迁移。预览分支单独使用测试库、存储桶和测试密钥，尚未隔离时可先关闭分支预览。

### 邮箱登录

1. 在 [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) 中选择由 Cloudflare DNS 托管的域名，核对退信 MX、SPF 和 DKIM 记录。向任意用户发送验证码需要 Workers Paid 和已验证的发信域名。免费方案或使用 `workers.dev` 发件地址时，只能向账号内已验证的收件地址发信，参见[发送限制](https://developers.cloudflare.com/email-service/platform/limits/)。
2. 在生产密钥管理器中生成 32 个随机字节，Base64 编码为 `AUTH_SECRET`。使用平台密钥管理，或将 `SECRETS_FILE` 指向仓库外权限受限的密钥文件，确保该文件只有部署账号可读。开发环境和生产环境应使用独立密钥。`AUTH_SECRET` 丢失会使已有密文无法恢复。
3. 构建前设置 `PIXIVIZ_MAIL_FROM` 为已验证的发件地址。配置会启用 `EMAIL` 发送绑定，声明 `AUTH_SECRET` 并设置 `EMAIL_FROM`。无需部署额外的收信转发器。没有发件地址时，网站保留本机收藏和历史功能。

```sh
export PIXIVIZ_MAIL_FROM='login@example.org'
test -n "$PIXIVIZ_DB_ID" && npm run build && npx cf deploy --prebuilt --dry-run --no-provision
```

确认预检包含 `EMAIL`、`EMAIL_FROM` 和 `AUTH_SECRET` 后，使用 `npx cf deploy --prebuilt --no-provision --secrets-file "$SECRETS_FILE"` 上传密钥并正式发布。不要将 `.dev.vars` 用于生产部署。用受控邮箱验证收信、登录和跨设备同步，轮换密钥前查看[账号迁移](migration.md#邮箱账号与同步)。

### 公告管理

应用数据库迁移后，使用站点管理邮箱完成首次登录。新账号默认为普通用户。授权操作员应在受控环境核实账号归属，再为该账号设置管理员角色。请勿在公开目录、工单或日志中列出管理员邮箱。

刷新或手动同步后，管理员可从“设置 → 管理面板”或“我的账号 → 管理面板”管理公告。撤权后应确认该账号无法继续管理公告。

- 可保存草稿、发布、修改、设定有效期、下架和删除。最多保留 50 条，`GET /announcements` 只返回最近更新的 10 条已发布且未过期的公告。正文按纯文本显示。操作遇到版本冲突时，先复制尚未保存的文字，再刷新列表确认其他人的改动。
- 页面启动及恢复联网时尝试检查，前台约每三分钟更新一次。后台暂停检查，回到前台时若已过期则补查。铃铛显示未读标记，展开单条或选择全部已读后保存在当前浏览器。公告修改后重新提示。读者也可在“设置 → 站点公告”手动刷新。
- 旧的 `settings.announcements` 仍可用于随域名配置发布的静态提示，在目录中维护。管理面板只写公告表，不改变 `/jdc` 版本。禁止强制缓存 `/admin` 和 `/account/*`，公告接口支持 ETag 条件请求。独立 API 和图片代理均不包含管理接口。

### 可选配置

非敏感选项由 `PIXIVIZ_` 前缀的构建环境变量传入。例如 `PIXIVIZ_PIXIV_MODE=web` 生成 `PIXIV_MODE` 绑定。修改后重新构建。各独立服务与本机 `.dev.vars` 使用不带前缀的运行时名称。

| 运行时名称                                                                   | 说明                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_STORAGE`                                                                | 默认 `d1`。`off` 关闭快照、推荐和作品归档。`r2` 为完整 Worker 增加私有 `ARCHIVE` 桶 `pixiviz-api`，保留 D1 推荐索引。参见[费用比较](storage.md)             |
| `API_SNAPSHOT_DAILY_LIMIT`                                                   | Worker 默认 `auto`，也可指定非负整数，0 暂停写入。参见[日限额](storage.md#先控制写入)                                                                       |
| `ARTWORK_DAILY_LIMIT`                                                        | 仅启用作品库时生效。Worker 默认 `auto`，每日 50,000 次作品写入或续期，0 暂停新增和合包，保留读取和撤回                                                      |
| `IMAGE_CACHE_MAX_BYTES`、`IMAGE_TRANSFORM`、`IMAGE_CDN_VARY`                 | 首项调节 LRU。后两项仅限 Docker，控制本地转码及直连节点 CDN 的格式区分，参见[图片代理调节](#图片代理调节)                                                   |
| `RECOMMENDATIONS`                                                            | `off` 停用推荐及本地画师搜索，仍可保留 API 快照                                                                                                             |
| `PIXIV_MODE`、`PIXIV_USER_AGENT`                                             | 默认为 `auto`。授权来源与可用性见 [API 说明](moderation.md)                                                                                                 |
| `DECISION_MODE`、`DECISION_MODEL`、`DECISION_SAMPLE`、`DECISION_DAILY_LIMIT` | [OpenRouter 审核](moderation.md#openrouter)开关、指定模型、低风险抽样比例和每日调用总上限                                                                   |
| `DECISION_FREE_DAILY_LIMIT`、`DECISION_PAID_DAILY_LIMIT`                     | 分级模式的免费与付费请求上限，付费默认为 0                                                                                                                  |
| `SEARCH_DISABLED`                                                            | `1` 暂停作品搜索、画师搜索和联想                                                                                                                            |
| `ALLOWED_ORIGINS`                                                            | API 和图片的允许来源列表，配置 `PIXIVIZ_DOMAINS` 时一体站自动取所有站点域名，独立节点需显式指定完整站点来源；启用具体来源后同时拦截缺失来源头或跨站盗链请求 |
| `NODE_AUTH_SECRET`、`PROBE_KEY`                                              | 可选服务端密钥。前者给一体站回源独立节点附加 HMAC 签名；后者供 `npm run smoke -- --probe-key` 命令行巡检放行                                                |
| `JINDAN_MIRRORS`                                                             | 已授权的 HTTPS 配置镜像来源，以逗号分隔                                                                                                                     |
| `PUBLIC_DIRECTORY`                                                           | D1 无活动版本时采用的公开 JSON，优先用 `/jdc` 动态发布                                                                                                      |
| `SPONSOR_API`                                                                | 可选的 HTTPS 发电服务根路径，兼容 `/current` 和 `/allSponsors`。还需在目录里打开 `settings.sponsor`                                                         |

敏感选项的**名称**填入 `PIXIVIZ_SECRETS`，内容经平台密钥管理或部署时 `--secrets-file` 提供。发信启用时 `AUTH_SECRET` 已自动声明。例如要启用模型和隔离风险计数，先设置 `PIXIVIZ_SECRETS=OPENROUTER_API_KEY,RISK_HASH_KEY`，再重新构建和上传对应生产密钥。不要将任何秘密写入公开配置、源文件或客户端环境。

### R2 作品库、快照与 JinDan 镜像

三项功能可以分别启用。先在目标 Cloudflare 账号开通 R2。如使用 Wrangler 操作远程资源，先确认 Wrangler 已获目标账号授权。

- 启用**长期作品库**前应用 `0011_artworks_pixiv.sql`，准备独立私有桶 `pixiviz-artworks`。一体站设置 `PIXIVIZ_ARTWORK_STORAGE=r2`，可保留 `PIXIVIZ_API_STORAGE=d1`，构建后预检应列出 `ARTWORKS`。独立 API Worker 在 `deploy/wrangler.api.jsonc` 中启用示例的 `ARTWORKS` 绑定。不要给 `works/v1/` 设置短期过期或公开访问。每个环境隔离数据库和桶，避免索引和对象错配。参见[长期作品库费用与回退](storage.md#按作品-id-长期保存)。
- 启用作品库且 `PUBLIC_NODE` 被当前目录授权时，自动 API 请求先经站点 Worker 转发给该节点，便于归档和故障取回。手选节点仍然直连。直接访问独立 Docker 节点的结果不会自动进入站点作品库。
- 要在 R2 保存 **API 快照**，在控制台或用 `npx wrangler r2 bucket create pixiviz-api` 创建私有桶，给 `public/v3/` 设置[对象生命周期](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)，至少保留一天。主站构建前设置 `PIXIVIZ_API_STORAGE=r2`，确认预检列出 `ARCHIVE`。账号、公告和推荐索引继续使用原 D1。

#### 同时托管目录和静态资源

主站直接提供 `/jdc`。将 `deploy/wrangler.jindan.jsonc` 复制到 `.local/wrangler.jindan.jsonc`，替换主站来源、镜像域名和桶名。镜像 Worker 只需绑定独立的私有 R2 桶和公开的 `SITE_ORIGIN`，不要绑定账号库、API 快照或登录密钥。两个域名共用一份数据，只能应对部分域名不可达的情况。

```sh
# 首次部署。示例配置使用 pixiviz-jindan 桶
npx wrangler r2 bucket create pixiviz-jindan
npx wrangler deploy -c .local/wrangler.jindan.jsonc --dry-run
npx wrangler deploy -c .local/wrangler.jindan.jsonc

# 每次发布主站前，使用本次正式构建，保留旧版文件
npm run build:wrangler
node scripts/mirror-assets.mjs pixiviz-jindan --remote
```

定时任务每小时从主站拉取有效的公开目录。第一次启用和切换版本时，可先用下方命令立即上传相同版本的 `directory.json`，把示例桶名替换成实际桶名。同步失败或收到更低版本会保留旧对象，过期后镜像返回 503。镜像只接受公开的 `GET /jdc` 和 `GET /_app/immutable/` 下的 JS、CSS。`mirror-assets.mjs` 会在上传完当前构建资源后写入私有的 `immutable.json` 清单；当主站正常在线时，镜像定时任务会自动保留当前清单中的全部活跃文件，并清理已被新版本取代且超过 7 天的旧版 `_app/immutable/` 产物（需立即清理上一版清单中的旧产物时可追加 `--prune`）。验证跨域请求时使用无 Cookie、无 Referer 的请求，确认不会收到交互式验证页面。

将主镜像来源写入 `PIXIVIZ_JINDAN_MIRRORS`，可另设一个 `PIXIVIZ_JINDAN_RECOVERY_MIRROR`，仅在 SW 恢复时加入目录查询。常规镜像最多 7 个，使用恢复专用地址时为它留一个名额。在 [D1 目录](migration.md#发布站点配置) 的 `services.assets` 中按顺序填写主备来源。部署前核对两个镜像的版本、文件和跨域响应，发布主站时直接使用上一步的构建产物。

#### 仅托管目录

也可创建单独的 `jindan-public` 桶，按 [JinDan 镜像说明](https://github.com/backrunner/jindan#optional-mirror-on-cloudflare) 核对 `DIRECTORIES` 绑定和 `APP=pixiviz`。保持桶私有，由镜像 Worker 对外提供目录。

在 Pixiviz 仓库按[动态目录说明](migration.md#发布站点配置)准备好 `.local/site.json`，使用与主站当前有效配置相同的版本号生成镜像。以下命令会写入远程对象，示例版本为 1。

```sh
npm run --silent directory -- .local/site.json 1 --mirror > .local/directory.json &&
  npx wrangler r2 object put jindan-public/directory.json --remote --file .local/directory.json --content-type application/json
```

在 JinDan 仓库运行 `npm ci`，预检后执行 `npx wrangler deploy -c packages/worker/wrangler.toml`。确认镜像地址的 `GET /jdc` 返回正确版本，再把镜像的 HTTPS 来源填入主站的 `PIXIVIZ_JINDAN_MIRRORS` 并重新构建发布。静态目录会在生成后 24 小时失效，需提前重新生成并上传。变更内容时同步递增两边的版本号。

要让已经安装 Service Worker 的浏览器在主站失联时继续浏览，请在目录中填好能独立访问的 `services.api` 和 `services.images`。账号服务仍只访问原站。仅配置迁移地址时，离线页会提供新站链接。

如需补齐丢失的 JS 和 CSS，可在 `services.assets` 填写独立静态站的 HTTPS 来源。把**同一次构建**输出的 `.svelte-kit/output/client/_app/immutable/` 原样发布到镜像的 `/_app/immutable/`，保留旧版文件。镜像需允许原站跨域读取，返回正确的 JavaScript 和 CSS 类型，关闭改写或二次压缩代码的功能。主站反向代理需保留 `X-Pixiviz-Build`、`X-Pixiviz-Shell` 和 CSP 响应头。只提供 `/jdc` 的目录 Worker 无需托管脚本。详见[恢复条件](migration.md#备用地址与-pwa)。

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

Docker API 使用 SQLite 持久卷，支持 `d1` 和 `off` 两种存储模式。请限制卷的访问权限，并通过独立的密钥管理服务提供 `TOKEN_ENCRYPTION_KEY`。备份时暂停写入或使用 SQLite 一致性备份。确保恢复环境能读取配套的加密密钥。API 与图片服务独立打包，只有图片容器安装 sharp 及其原生依赖。

## 公开接口和图片缓存

1. 发布前给一体站和独立 API Worker 的数据库应用 `0010_cache_budget_pixiv.sql`。核对[持久化日限额和费用估算](storage.md)。Docker 在启动时创建对应表。独立图片 Worker 无需 D1。
2. Worker 通过 [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) 和 `waitUntil` 在当前机房缓存公开数据。域名、审核策略、数据源和节点版本参与隔离。API 使用规范化参数的摘要，同一预览路径的所有 Accept 共用一份源格式缓存。命中后仍检查撤回、来源和 CORS。不要在外层对整个 Worker 开启强制缓存，这会跳过检查。
3. 使用 Cloudflare 代理直连 Docker 节点时，将 [两条节点 Cache Rules](../deploy/cache-rules.edge.json) 按给定顺序追加到目标区域的 `http_request_cache_settings` 阶段。按实际情况替换主机名，保留其他规则。先排除节点动态请求，再仅对指定公开 GET 采用源站 TTL。保留完整查询串和 Origin。按 [Vary 设置](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/#vary) 为 Accept、Origin 选 passthrough，避免丢失 q=0 或串用跨域头。核对没有后续规则覆盖，清理旧节点图片缓存后再设置 `IMAGE_CDN_VARY=1` 并重建图片容器。仅发送 `Vary: Accept` 无法保证未配置的 CDN 正确分流，所以默认用 [Cloudflare-CDN-Cache-Control](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/) 禁止在此类 CDN 共享协商响应。Worker 内部的源格式缓存和节点内存缓存无需这个开关。
4. 核对同一预览带 `Accept: image/avif,image/webp`、`image/webp`、`*/*` 的响应，交替两个合法 Origin 重试。确认 Content-Type 与实际字节一致。直连 Docker 的协商预览需返回 `Vary: Accept`，通过 Worker 的同一图片应始终返回相同字节。受限来源还需包含 `Vary: Origin`。公开 API 查看 `X-Pixiviz-Edge: hit`，直连节点查看 `CF-Cache-Status`。外层 CDN 命中可能保留首次回源的 `X-Pixiviz-Cache: miss`。CDN 命中不会回源核对撤回，紧急撤回、调整跨域白名单或审核策略时及时清理该节点对应缓存，若需要每次查验就不要在节点前缓存响应。

| 数据                                                         | 服务端复用范围                                                                                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 榜单、详情、相关、画师及动图元数据                           | Worker 内部最多复用到原快照失效，命中继续移除撤回作品。本地推荐单独缓存 60 秒。直连节点公开 JSON 浏览器 60 秒，共享缓存 180 秒                |
| 公开目录、应用清单、公告                                     | 目录和清单共用最多 30 秒的公开配置。服务端授权仍查当前目录。公告最多 15 秒，受公告到期时间限制，保留 ETag。管理操作会清除本域名当前机房的副本 |
| 公开发电名录                                                 | 仅缓存已过滤的页面展示字段 60 秒，按上游、审核策略、本月或全部区分。每次仍查目录是否开放                                                      |
| 预览、头像、背景                                             | 只接收已知长度、完整的 200 响应，单张最多 3 MiB，缓存 300 秒。进程或 isolate 内先查字节 LRU，再查 Cloudflare。命中提升优先级，过期时间不顺延  |
| 原图、动图 ZIP、下载、Range、条件请求、HEAD                  | 跳过预览缓存和转码，流式传输，保留源文件分段和校验语义。原图和 ZIP 不进 Service Worker                                                        |
| 搜索、联想、账号、管理、健康检查、错误、仅本地审核、过期兜底 | 不进共享边缘缓存。搜索仍执行风险检查。健康检查直达服务。账号与管理页面始终私有                                                                |

### 图片代理调节

- `IMAGE_CACHE_MAX_BYTES` 控制每个实例的 LRU 正文字节上限，0 关闭内存层，最多 512 项。Docker 默认 32 MiB，上限 512 MiB。一体站构建用 `PIXIVIZ_IMAGE_CACHE_MAX_BYTES`，独立 Worker 用 `IMAGE_CACHE_MAX_BYTES`，默认 4 MiB，上限 8 MiB。额外限制并发缓冲的输入总量为 6 MiB。头部、响应副本和编码器另占内存。[Worker 内存限制](https://developers.cloudflare.com/workers/platform/limits/#memory) 为每个 isolate 128 MB。
- Docker 默认对客户端明确支持的静态 JPEG、PNG 预览尝试 WebP 或 AVIF。按 Accept 权重选择，同权时优先 AVIF。sharp 最多并行 2 次，输入不超过 4,194,304 像素。忙碌、失败、输出变大或禁止转换时原样返回。设置 `IMAGE_TRANSFORM=off` 可关闭。
- 一体站和独立图片 Worker 的 `/image/` 代理都按源格式流式透传，不调用图片转换服务。预览在后台读取一份受大小限制的副本，只有长度完整才写缓存。经 Worker 回源到固定的自部署节点时，普通预览使用 `Accept: */*`，显式下载保留 `application/octet-stream`。响应声明 `no-transform`。客户端要获得自部署转码，在目录的 `images` 项中直接选择节点。

## 验收

使用下面两组配置分别验证带邮件的 R2 站点和默认 D1 站点。在没有设置生产环境变量的终端运行。两次都会覆盖预构建目录，发布时请重新加载目标环境变量并执行 `npm run build`。

```sh
npm ci
npm run check
npm test
PIXIVIZ_API_STORAGE=r2 PIXIVIZ_ARTWORK_STORAGE=r2 PIXIVIZ_MAIL_FROM=login@example.org npm run test:cloudflare
npm run test:cloudflare
```

`test:cloudflare` 先构建 SvelteKit 并执行部署预检，再用 Wrangler 生成两个独立 Worker 的部署包。测试在 [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/get-started/) 中启动这三份产物，加载预编译的审核模块和临时数据库，检查资源绑定、筛选结果、D1 或 R2 持久化、图片 Cache API 命中、模拟邮件、SSR、PWA 资源和独立路由边界。上游由测试提供，测试不会发布、修改生产数据库或寄出邮件。真实发信、域名和公网回源需要在目标环境另行验收。

一体版、API、图片和 JinDan Worker 使用同一[兼容日期](https://developers.cloudflare.com/workers/configuration/compatibility-dates/)。升级 Wrangler 时对齐本地 workerd 支持的日期，同时更新 `cloudflare.config.ts`、三个 `deploy/wrangler.*.jsonc` 和 `scripts/local-d1.mjs`。更新安装脚本依赖后，使用 npm 12 的 `npm install-scripts ls` 检查版本并复核 `package.json` 中的授权。同步核对 `Dockerfile` 的 Node.js 镜像和 esbuild 版本。CI 在干净安装后运行 `npm audit --audit-level=high`，高危及以上告警将使检查失败。

按 [Workers 平台限制](https://developers.cloudflare.com/workers/platform/limits/) 核对未压缩的 Worker 代码大小（64 MiB）、单个静态文件（25 MiB）和免费版静态文件数（20,000 个）。运行时 CPU、内存及请求数量仍受套餐限制。上线前应在实际套餐查看首页 SSR、搜索和批量审核的 CPU 时间与错误率。

用 `npm run build:services` 查看独立构建，`dist/*.inputs.json` 记录入口依赖。构建脚本会在图片服务引入 上游 API 或数据库，或 API 引入图片服务时失败。

### 线上验收

`GET /v1/ping` 和 `GET /image/health` 可以确认服务在运行。进一步验收时按实际部署拓扑选择以下一条命令。检查使用公开访客请求，不携带账号 Cookie，也不会发送邮件。可能产生上游请求、缓存写入及模型费用。

```sh
# 一体版检查首页服务端渲染、公告表、动态目录、PWA 和管理页匿名访问限制
# 生产启用来源限制后，通过 PIXIVIZ_PROBE_KEY 或 --probe-key 传入配置的 PROBE_KEY
# 显式指定作品 ID 时还会核对详情页首屏及规范网址
npm run smoke -- --api https://gallery.example.org --site --id 153768621

# 同一域名下的独立 API 和图片代理，例如 Caddy
npm run smoke -- --api https://services.example.org

# 两个独立域名，同时验证各自只开放对应路由
npm run smoke -- --api https://api.example.org --images https://img.example.org --split
```

检查覆盖作品、搜索、拦截、图片和推荐。使用默认持久化时，第二次请求同一作品详情应为 `hit`。主动关闭存储时应连续两次为 `off`。如出现 `write-failed`，即使 HTTP 状态为 200 也会判为失败，请核对迁移、存储绑定及配额。配置过动态目录时，确认打印的版本号与线上预期一致。默认示例作品若已下架，可用 `--id` 指定另一件公开的全年龄作品。
