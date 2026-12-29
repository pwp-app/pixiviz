# 节点迁移与旧线路下线

## 预发布接入

首个统一节点为 `edge.pixiviz.xyz`。先在 `new.pixiviz.xyz` 验收，保留现网入口。按[发布站点配置](migration.md#发布站点配置)只替换目录中的 `services`，保留其余字段。`sites` 用于站点迁移，JinDan 镜像需单独提供 `/jdc`。

```json
{
  "services": {
    "api": ["https://edge.pixiviz.xyz"],
    "images": ["https://edge.pixiviz.xyz"],
    "downloads": ["https://edge.pixiviz.xyz"]
  }
}
```

- 在同一域名按路径分流。`/v1/*` 交给 API 容器，`/image/*` 交给图片容器，预览、原图和动图下载共用后者。保留路径前缀及 `Origin`、`Vary`、`Range`，避免重定向和交互式验证。已有 Apache 监听 80/443 时可反代至回环端口，无需再让 Caddy 占用这两个端口。
- 两个服务的 `ALLOWED_ORIGINS` 先允许 `https://new.pixiviz.xyz`，切换前加入 `https://pixiviz.xyz`、`https://pixiviz.pwp.app`。允许无 Referer 的首屏请求。站点如另设 CSP，检查 `connect-src` 和 `img-src`。
- 扩容时使用同级的 `edge2.pixiviz.xyz`、`edge3.pixiviz.xyz`，逐台验收后将 HTTPS 来源追加到能够承接的服务列表。每台独立回源、监控和回退。同一账号的刷新凭据只交给一个[授权池](moderation.md#多账号授权池)，旧服务即使没有流量也可能定时刷新。

### 首次接入记录

2026-12-29 在预发布站的 D1 发布了目录第 2 版，三个服务列表如上。第 1 版使用本站服务，回退前先确认本站的上游可用性。此次没有调整两个正式入口。

香港节点使用 Cloudflare 代理和 Apache HTTPS 虚拟主机，证书由 Certbot 续签。两个 Docker 服务只发布回环端口，分别使用 `api`、`image-proxy` 构建目标。当前为访客模式，未分发 Pixiv 刷新凭据或模型密钥。独立 API 将审核后的快照与推荐索引保存在自己的 SQLite 数据卷。预发布站的账号和配置仍在 Cloudflare D1，两个存储之间没有自动复制。

### 本站兜底

浏览器连接节点超时，或读者选择「优先本站」时，可以让一体站的公开接口从指定的统一节点读取数据。构建 Worker 时设置 `PIXIVIZ_PUBLIC_NODE=https://edge.pixiviz.xyz`。只接受完整的 HTTPS 来源，不加路径或末尾斜杠。目标应为独立服务，避免指向自身或形成相互转发。

节点必须同时出现在当前站点目录的 `api` 列表。预览还需授权 `images`，原图与动图包还需授权 `downloads`。撤销对应目录项或移除部署配置后，该路径恢复使用一体站自身的上游。切换前应核对该上游可用性。

Worker 按公开接口的参数白名单重新构造请求，不传用户 Cookie 或授权头。返回的数据经过本站过滤、撤回检查和缓存流程，本站快照与节点源站按各自的缓存期限更新。接入同一源站只能改善浏览器直连失败的情况。源站本身故障时仍需另一个健康节点。

## 测速与验收

浏览器只在自动模式有多个候选节点时测速。API 使用 `GET /v1/ping`，图片和下载复用 `GET /image/health`。同一时间最多有两个探测，单次限时 2.5 秒，正常结果保留 5 分钟。连接失败或服务异常的节点暂时跳过 60 秒，下次刷新时复测。计时只保存在当前页面内存。手选优先级独立于测速，页面不可见、离线或浏览器启用节省流量模式时不发起新探测。

运维验收还要测真实原图下载，按服务调整列表。下载异常可以只撤下该节点的 `downloads`。遇到内容拦截、审核不可用或限流时，禁止换节点绕过。节点的错误响应也要为获准站点保留跨域响应头，图片路径可同时设置 `Timing-Allow-Origin` 以便判断加载失败原因。

```sh
npm run smoke -- --api https://edge.pixiviz.xyz
curl --fail --silent --show-error https://new.pixiviz.xyz/jdc
```

1. 对每个统一节点直接运行[验收脚本](deployment.md)，核对榜单、详情、搜索、敏感词拦截、缓存和真实图片。`--split` 用于互相隔离的两个域名，`--site` 用于一体站的同源服务。
2. 核对目录版本与三组来源。禁用 JS 验证首屏，再用浏览器自动选线和手选线路分别验证翻页、详情、原图及动图下载。对照节点访问统计与浏览器网络面板，排除同源回退掩盖故障。确认登录与同步仍走站点。
3. 在预发布环境模拟单项超时，确认其余服务仍可用。遇到审核漏放立即停用受影响的线路，检查缓存。若首屏、跨域下载或授权刷新持续失败，暂停切换。将上一份可用配置以**更高版本**重新发布到站点和所有镜像，复核 `/jdc` 和实际请求。清空列表前先验证同源能力。

## 旧域名核对清单

下表记录各版本使用过的域名，均未在本次接入时删除。已核实香港 Apache 仍配置了 `pixiviz-api-tc.pwp.link` 和 `pixiv-image-tc.pwp.link` 虚拟主机。迁移完成后再逐项核实流量、DNS、Tunnel 路由和容器映射，按下列步骤下线。

| 依据                                                               | 待核对域名                                                                                                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `a38cbab:src/config.json` 默认 API                                 | `pixiviz-api-tc.pwp.link`、`pixiviz-api-rn.pwp.link`                                                                                                                                        |
| 同版默认图片与下载                                                 | `pixiv-image.pwp.link`                                                                                                                                                                      |
| `3a5e8f2` 的默认图片与下载，`a38cbab:public/index.html` 仍有预连接 | `pixiv-image-tc.pwp.link`                                                                                                                                                                   |
| 更早版本使用过，同版 HTML 仍有预连接                               | `pixiv-image-jp.pwp.link`                                                                                                                                                                   |
| 仅作历史候选，见 `src` 和 `public/index.html` 的 Git 历史          | `pixiviz-api-hk.pwp.link`、`pixiviz-api-us.pwp.link`、`pixiv-image-cc.pwp.link`、`pixiv-image-cr.pwp.link`、`pixiv-image-lv.pwp.link`、`pixiv-image-ru.pwp.link`、`pixiv-image-us.pwp.link` |

1. 查旧版 `cfs.tigo.pwp.app/pixiviz-prod.json` 覆盖项、已安装 PWA 和用户手选线路。旧版使用 `/v1/detail` 和缺少 `/image` 前缀的图片路径，直接改 DNS 会破坏兼容性。仍有旧客户端时保留兼容入口并执行相同审核。
2. 两个正式入口切换后，按主机名观察有效请求，建议至少覆盖旧版页面与 API 的 7 天缓存期。有活跃客户端就延长观察。记录每条 DNS、Tunnel 公共主机名、上游及回退配置，核对其他应用依赖。
3. 仅在确认专用、无依赖且回退可用后，逐个停用旧路由并观察错误率。异常时恢复该条路由。确认稳定后清理对应 DNS 和专用容器，保留共享 Tunnel、连接器和数据卷。

保留 `pixiviz.xyz`、`pixiviz.pwp.app` 站点入口和 `worker.pixland.pwp.app` 迁移服务。其他 Pixland 服务、远程配置、共享字体服务及第三方代理均不在本次下线范围。
