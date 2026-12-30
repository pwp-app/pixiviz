# 节点迁移与旧线路下线

## 正式入口与节点

正式站使用 `pixiviz.xyz` 和 `pixiviz.pwp.app`。两个入口共用 [SvelteKit Worker 和 D1](deployment.md#使用已有-wrangler-登录发布一体站)，各自提供同源的账号、公告、动态目录和 PWA。D1 目录第 4 版向浏览器提供香港和 RackNerd 两个节点。首屏按目录顺序优先香港，同源 API 和图片回源仍固定到香港的 `hk-app-tiered-1`。

核对两个入口的 `/jdc`，其中 `sites` 和 `settings.migrateFrom` 均应为空，两个站点之间不提示搬迁。以下为目录中与节点相关的字段。未来调整线路时再按[发布站点配置](migration.md#发布站点配置)增加目录版本，保留其余字段。

```json
{
  "services": {
    "api": ["https://edge.pixiviz.xyz", "https://edge2.pixiviz.xyz"],
    "images": ["https://edge.pixiviz.xyz", "https://edge2.pixiviz.xyz"],
    "downloads": ["https://edge.pixiviz.xyz", "https://edge2.pixiviz.xyz"]
  }
}
```

- 在同一域名按路径分流。`/v1/*` 交给 API 容器，`/image/*` 交给图片容器，预览、原图和动图下载共用后者。保留路径前缀及 `Origin`、`Vary`、`Range`，避免重定向和交互式验证。已有 Apache 监听 80/443 时可反代至回环端口，无需再让 Caddy 占用这两个端口。
- API 和图片容器均设 `ALLOWED_ORIGINS=https://pixiviz.xyz,https://pixiviz.pwp.app`，同步调整反代上的 `Timing-Allow-Origin`。保留无 Referer 的首屏请求。站点如另设 CSP，检查 `connect-src` 和 `img-src`。
- 再次扩容时使用同级的 `edge3.pixiviz.xyz` 等域名，逐台验收后将 HTTPS 来源追加到能够承接的服务列表。每台独立回源、监控和回退。同一账号的刷新凭据只交给一个[授权池](moderation.md#多账号授权池)，旧服务即使没有流量也可能定时刷新。

### 首次接入记录

2026-12-29 在 `new.pixiviz.xyz` 验收时向 D1 发布了目录第 2 版，三个服务列表均只含香港节点。第 1 版使用本站服务，回退前先确认本站的上游可用性。

香港节点使用 Cloudflare 代理和 Apache HTTPS 虚拟主机，证书由 Certbot 续签。两个 Docker 服务只发布回环端口，分别使用 `api`、`image-proxy` 构建目标。首次接入时为访客模式，未分发 Pixiv 刷新凭据或模型密钥。独立 API 将审核后的快照与推荐索引保存在自己的 SQLite 数据卷。站点的账号和配置保存在 Cloudflare D1，两个存储之间没有自动复制。

### 香港节点接管刷新

2026-12-30 在预发布环境将香港节点从访客模式切到 `PIXIV_MODE=app`。香港 API 是该账号唯一的刷新方。保留 API 的持久数据卷、原始授权池和配套加密密钥，三者需配套恢复。Cloudflare Worker 的 `PIXIVIZ_PIXIV_MODE=web` 禁止本站发起刷新，`PIXIVIZ_PUBLIC_NODE=https://edge.pixiviz.xyz` 与 `PIXIVIZ_PUBLIC_NODE_REVISION=hk-app-tiered-1` 同时设置。再次部署时保留这些配置。旧 Worker 的授权记录在交接后可能已经失效，不能用于恢复刷新。

- 私有端口以 `API_STORAGE=off` 验证未缓存的 App 请求，确认 `X-Pixiviz-Source` 为 `app`、`X-Pixiviz-Cache` 为 `off`。随后在同一数据卷上启用 SQLite 快照，验证详情首次写入、再次命中、原图分段下载与拒绝路径，再切换反代。图片代理仅通过私网核对已撤回作品，无需挂载 API 密钥或数据库。
- 反代只在此虚拟主机上信任来自 [Cloudflare 官方网段](https://www.cloudflare.com/ips/)的访客地址头，删除外来转发链后由 Apache 重建。网段变更后更新信任列表，检查 Apache 配置并平滑重载。
- 访客容器已停用，保留回退配置。回退前核对新撤回记录和审核策略，切换时更换 Worker 的节点版本。回退仅改变公开服务，不会把刷新职责交还给旧实例。

### RackNerd 接入

2026-12-30 在 RackNerd 用 `eee30d5` 构建独立 API 和图片代理，部署目录为 `/opt/pixiviz-edge`。第 3 版先开放图片和下载，第 4 版在免费审核与 App 接口通过验收后加入 API。回退时从最新目录的对应列表中移除第二节点，保留其他设置，以更高版本发布。

- `edge2.pixiviz.xyz` 通过代理 CNAME 接入原有的 `pixiviz-api-rn` 隧道。只有 `/v1/` 和 `/image/` 转发到 `http://pixiviz-rn-gateway:8080`，其余路径返回 404。内部 Caddy 在 `pixiviz-server_default` 网络中接收连接，重建访客地址头。旧 API 保持停止，清理旧容器时保留连接器和该网络。
- 两台机器分别刷新各自的 Pixiv 账号，SQLite 数据卷、初始授权和加密密钥按节点配套保管。图片容器只通过内部端口检查撤回状态，不挂载数据库或密钥。两个节点的快照、撤回记录和风控计数分别维护。

### 香港和 RackNerd 的共享审核预算

两个 API 指向同一个审核 Worker。它只接受经项目密钥签名的短时请求，使用同一个名为 `pixiviz` 的 SQLite Durable Object 管理预算。图片代理无需密钥。API 只发送脱敏后的审核内容，不发送访客 IP、原始身份信息或 OpenRouter 密钥。账本仅保存计数、时间、金额和短期去重用的随机请求 ID。

```dotenv
DECISION_MODE=tiered
DECISION_POOL_URL=https://pixiviz-review.pwp.workers.dev
DECISION_SAMPLE=0.02
DECISION_DAILY_LIMIT=500
DECISION_FREE_DAILY_LIMIT=500
DECISION_PAID_DAILY_LIMIT=0
```

启用 `DECISION_POOL_URL` 后，节点只走共享审核路径。本地三项调用次数上限只用于撤销共享配置后的独立模式。共享服务故障时不会改走本地付费模型。

- 每个 UTC 自然日从 [OpenRouter 的限额接口](https://openrouter.ai/docs/api_reference/limits)读取 `free_model_daily_requests.remaining`，并定期向下校准。各节点按需求共用余额，合计每滚动分钟最多发出 20 次免费请求。仅在免费配额不足时考虑付费。账号限制、安全拒绝和身份验证失败不会触发付费重试。
- 普通搜索基础抽检率为 2%，风险升高时提高抽检率。免费池不足时，已抽中的搜索和必检搜索优先使用 [Decider v1.2](https://openrouter.ai/perplexity/pplx-decider-v1.2)，作品批次按 20% 抽检，每批最多 40 条。强制零数据保留和禁止数据收集，禁用备用模型。没有完成必检的搜索返回 503。仅本地审核的作品结果不进入快照或推荐索引。
- 费用按 UTC 自然月累计，项目预算为 5 美元。共享账本使用 4.70 美元月限额、0.15 美元日限额，常规抽检最多使用各限额的 80%。余量留给必检、计费精度和延迟。模型输入单价最高每百万 token 0.02 美元，输出和单次固定费用为零。每笔先按整个上下文预留 5,243 微美元，收到 `usage.cost` 后向上取整至微美元结算。超时和缺失账单保留预留额，异常超价冻结当月付费。最后一分钟暂停付费以减少跨日结算。
- 账本还参考项目密钥的 `usage_monthly`。其他项目可以共享账号的免费池，付费应使用各自的项目密钥。账本只能约束经此服务发出的请求。建议同时给 Pixiviz 专用密钥设置 5 美元的每月上限。

使用 `wrangler deploy -c deploy/wrangler.review.jsonc --secrets-file .secrets/openrouter.env` 首次部署，文件仅含 `OPENROUTER_API_KEY`，与各 API 的项目密钥一致。后续部署保留原绑定、对象名称和迁移历史。禁止并行建立第二个生产账本。先用合成搜索词验证签名请求能得到判定，再逐台替换 API。可用 `pooledDecisions` 签名发送 `{"kind":"usage"}` 检查当月和当日微美元计数及免费余额。回退时移除两台 API 的 `DECISION_POOL_URL`，保留本地付费次数为零，并保留原账本。

### 本站兜底

浏览器连接节点超时，或读者选择「优先本站」时，可以让一体站的公开接口从指定的统一节点读取数据。构建 Worker 时设置 `PIXIVIZ_PUBLIC_NODE=https://edge.pixiviz.xyz`。只接受完整的 HTTPS 来源，不加路径或末尾斜杠。目标应为独立服务，避免指向自身或形成相互转发。

节点必须同时出现在当前站点目录的 `api` 列表。预览还需授权 `images`，原图与动图包还需授权 `downloads`。撤销对应目录项或移除部署配置后，该路径恢复使用一体站自身的上游。切换前应核对该上游可用性。

同一节点域名变更上游或审核策略时，先确认节点已启用新策略，再用新的 `PIXIVIZ_PUBLIC_NODE_REVISION` 构建和部署 Worker，例如 `hk-app-tiered-1`。版本号限 1 至 64 个英文字母、数字、下划线或短横线，首字符须为字母或数字。新版本隔离本站的节点快照和推荐索引，撤回记录仍然有效。未设置时沿用旧缓存。回退时也应使用新版本号，避免复用旧审核结果。

Worker 按公开接口的参数白名单重新构造请求，不传用户 Cookie 或授权头。首屏渲染、同源 API 和图片转发访问节点时都使用站点的 `Origin` 和固定的 `Pixiviz` 服务端 User-Agent。跨 Cloudflare 区域的请求缺少 User-Agent 时会触发节点的防火墙规则。该标识仅用于说明请求方，不能用作授权凭据。

返回的数据经过本站过滤、撤回检查和缓存流程，本站快照与节点源站按各自的缓存期限更新。接入同一源站只能改善浏览器直连失败的情况。源站本身故障时仍需另一个健康节点。

## 测速与验收

浏览器只在自动模式有多个候选节点时测速。API 使用 `GET /v1/ping`，图片和下载复用 `GET /image/health`。同一时间最多有两个探测，单次限时 2.5 秒，正常结果保留 5 分钟。连接失败或服务异常的节点暂时跳过 60 秒，下次刷新时复测。计时只保存在当前页面内存。手选优先级独立于测速，页面不可见、离线或浏览器启用节省流量模式时不发起新探测。

运维验收还要测真实原图下载，按服务调整列表。下载异常可以只撤下该节点的 `downloads`。遇到内容拦截、审核不可用或限流时，禁止换节点绕过。节点的错误响应也要为获准站点保留跨域响应头，图片路径可同时设置 `Timing-Allow-Origin` 以便判断加载失败原因。

```sh
(
  set -e
  for node in edge.pixiviz.xyz edge2.pixiviz.xyz; do
    npm run smoke -- --api "https://$node" --id 153768621
  done
  for host in pixiviz.xyz pixiviz.pwp.app; do
    curl --fail --silent --show-error "https://$host/jdc"
    npm run smoke -- --site --api "https://$host" --id 153768621
  done
)
```

1. 对每个统一节点直接运行[验收脚本](deployment.md#线上验收)，核对榜单、详情、搜索、敏感词拦截、缓存和真实图片。`--split` 用于互相隔离的两个域名，`--site` 用于一体站的同源服务。示例作品下架时改用其他公开的全年龄作品。
2. 核对目录版本与三组来源。禁用 JS 验证首屏，再用浏览器自动选线和手选线路分别验证翻页、详情、原图及动图下载。对照节点访问统计与浏览器网络面板，排除同源回退掩盖故障。确认登录与同步仍走站点。
3. 脚本不带 `Origin`。另外交替使用两个正式来源请求节点上同一条公开 API 和同一张预览图，检查 `Access-Control-Allow-Origin` 与每次请求的来源一致，`Vary` 包含 `Origin`。再带上 `Origin: https://new.pixiviz.xyz` 请求，两条路径均应返回 403。
4. 在隔离环境模拟单项超时，确认其余服务仍可用。遇到审核漏放立即停用受影响的线路，检查缓存。若首屏、跨域下载或授权刷新持续失败，暂停切换。需要回退目录时，将上一份可用配置以**更高版本**重新发布到站点和所有镜像，复核 `/jdc` 和实际请求。清空列表前先验证同源能力。

## 旧域名下线清单

2026-12-30 两个正式域名均已绑定同一个 Worker，旧站的 A、AAAA 和临时 Worker 路由已移除。已解除 `new.pixiviz.xyz` 自定义域名绑定，关闭 workers.dev 和版本预览。公网复核时预发布入口和以下五条旧线路均无 A 或 AAAA 应答。

| 依据                                                               | 已下线的旧域名                                       |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| `a38cbab:src/config.json` 默认 API                                 | `pixiviz-api-tc.pwp.link`、`pixiviz-api-rn.pwp.link` |
| 同版默认图片与下载                                                 | `pixiv-image.pwp.link`                               |
| `3a5e8f2` 的默认图片与下载，`a38cbab:public/index.html` 仍有预连接 | `pixiv-image-tc.pwp.link`                            |
| 更早版本使用过，同版 HTML 仍有预连接                               | `pixiv-image-jp.pwp.link`                            |

香港 Apache 已停用两条旧虚拟主机和对应的证书续期，保留原配置与数据卷。两个旧主机名在本机验证均返回 404。`pixiviz-api-rn` 隧道已移除旧域名和端口 3000 的映射，现仅承载第二节点。其他旧源站仅撤销上述公网解析。

旧版 PWA 可能直接请求 `/v1/detail` 和缺少 `/image` 前缀的旧图片路径。不要把旧地址指向香港节点。仍在旧页面时关闭相关标签页或已安装的应用，再联网打开原域名以更新 `/service-worker.js`。避免清除浏览器站点数据，以保留旧账号迁移所需的本机记录。

Git 历史中的其他候选域名仅供追溯，不在此次清理范围。它们包括 `pixiviz-api-hk.pwp.link`、`pixiviz-api-us.pwp.link`、`pixiv-image-cc.pwp.link`、`pixiv-image-cr.pwp.link`、`pixiv-image-lv.pwp.link`、`pixiv-image-ru.pwp.link` 和 `pixiv-image-us.pwp.link`。

保留 `pixiviz.xyz`、`pixiviz.pwp.app` 站点入口和 `worker.pixland.pwp.app` 迁移服务。其他 Pixland 服务、远程配置、共享字体服务及第三方代理均不在本次下线范围。
