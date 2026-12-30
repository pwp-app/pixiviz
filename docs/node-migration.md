# 接入和迁移独立节点

一体站可以独立提供页面、公开接口和图片。需要分开部署时，先按[部署说明](deployment.md)启动服务，再发布[动态目录](migration.md#发布站点配置)。本文以自有域名为例。主机清单、网络配置、密钥、发布记录和备份位置请保存在访问受限的运维系统中。

## 配置公开目录

浏览器根据 `services` 里的来源选择服务。仅填写可公开访问且由你信任的 HTTPS 来源。分开部署时按职责填写各列表，未提供的服务用空数组表示。

```json
{
  "services": {
    "api": ["https://services.example.org"],
    "images": ["https://services.example.org"],
    "downloads": ["https://services.example.org"]
  }
}
```

这只是目录片段。发布时保留其他站点设置，使用更高的目录版本号，并验证客户端实际收到的服务列表。

## 配置站点回源

需要让服务端渲染和同源请求访问同一个独立节点时，在构建一体站之前设置以下变量。

```sh
export PIXIVIZ_PUBLIC_NODE=https://services.example.org
export PIXIVIZ_PUBLIC_NODE_REVISION=release-1
```

- 目标必须列入 `services.api`。预览还需列入 `images`，原图和动图包还需列入 `downloads`。避免回指站点自身或形成循环。
- 独立节点建议显式设置 `ALLOWED_ORIGINS` 为站点来源，并在站点与节点同步配置相同的 `NODE_AUTH_SECRET` 密钥，以便节点对站点回源请求做 HMAC 验签并豁免单出口 IP 限流。
- 同域名下更换上游或审核策略时，先验证节点，再更新版本号并重新构建站点。这会隔离旧快照和推荐索引，撤回记录仍然有效。回退时也使用新版本号。
- 浏览器直连和站点回源需要分别测试。若它们依赖同一节点，节点故障会同时影响两条路径。

## 共享审核预算

多个独立 API 需要共用审核额度时，可以按 [审核服务配置](../deploy/wrangler.review.jsonc) 部署一个共享服务。通过平台密钥管理为该服务与调用方提供一致的 `OPENROUTER_API_KEY`。在 API 端配置 `DECISION_MODE=tiered` 与 `DECISION_POOL_URL`，再用合成数据测试。升级时保留原有 Durable Object 绑定和迁移历史，避免重复记账。详见[内容审核](moderation.md#openrouter)。

## 迁移与验收

1. 记录现有配置版本，备份持久数据并验证可恢复性。使用独立测试凭据检查目标环境。交接授权时，同一账号只能由一个服务负责刷新。
2. 在变更目录前完成[节点验收](deployment.md#线上验收)，验证公开列表、详情、搜索、图片、下载和撤回检查。需要转码时再检查[图片缓存](deployment.md#公开接口和图片缓存)。
3. 逐个替换节点。确认站点首屏、浏览器直连和站点回源均正常后，再停止旧服务。保留足够时间让已安装的客户端更新目录。
4. 需要回退时，将上一份可用配置以更高版本发布，保留最新授权状态。旧地址停止使用后检查残留解析、证书和服务绑定。
