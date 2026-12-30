# API 与内容安全

## 可用性和授权

默认 `PIXIV_MODE=auto`。没有 Pixiv 授权时，通过公开排行、详情和检索接口提供访客浏览。上游对未登录的画师名搜索有限制，站点可按 ID 打开画师，名称前缀仅匹配当前推荐库中已收录的创作者。`web` 固定使用公开接口。`app` 仅使用服务端获得授权的 App 接口，联想词使用 [App 的标签联想接口](https://github.com/upbit/pixivpy/issues/81)，原始标签和翻译均经审核。

参考了 [PixivPy 请求与刷新流程](https://github.com/upbit/pixivpy/blob/master/pixivpy3/api.py)、[App 接口参数](https://github.com/upbit/pixivpy/blob/master/pixivpy3/aapi.py)、[Web RPC 记录](https://github.com/Nandaka/PixivUtil2/wiki/WEB-RPC) 和原 [pixiviz-server](https://github.com/pwp-app/pixiviz-server)。这些是社区记录的协议，随时可能调整。只应连接自己有权使用的上游。网站不接收 Pixiv 登录密码，不提供账号代登。

| 使用方式 | 服务端密钥                                                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 临时访问 | `PIXIV_ACCESS_TOKEN`，过期后由运营方更新                                                                                                                 |
| 持续刷新 | `PIXIV_REFRESH_TOKEN`、`PIXIV_CLIENT_ID`、`PIXIV_CLIENT_SECRET`、`PIXIV_HASH_SECRET` 和 `TOKEN_ENCRYPTION_KEY`。最后一项是单独生成的 32 字节 Base64 密钥 |

刷新凭据优先于临时 Token。`PIXIV_USER_AGENT` 可随获授权的客户端调整。刷新只向固定 OAuth 端点发送，16 秒数据库租约协调并发，剩余 90 秒进入提前刷新期。成功后才原子替换 AES-GCM 加密的访问和刷新凭据。普通失败冷却 60 秒，授权失效冷却 15 分钟，也尊重 `Retry-After`。刷新失败时可继续使用未过期且未被拒绝的旧值。上游明确报授权失效时最多刷新并重试一次。

数据库中的授权槽由客户端 ID 和初始刷新凭据的摘要选定。更换初始凭据会选择新槽，旧槽需要运营方在核对后清理。直接丢掉加密密钥会导致无法读取最新轮换结果。不要让使用同一刷新凭据的多个实例各自维护一份数据库。

幂等读取对网络中断和部分网关错误最多重试一次。`auto` 在 App 临时故障时可退回公开接口，画师搜索可退回本地索引。403、404 和频率限制均保留原有决定。授权刷新、发信和模型 POST 不会自动重放。

排查 403 时，使用 `wrangler tail` 查看 `provider-denied` 事件。事件只包含上游主机、响应分类和可选的 Ray ID。`challenge` 表示上游明确返回 [Cloudflare 验证页](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)，`html` 仅表示收到 HTML，无法仅凭格式判断拒绝原因。两者均向请求方返回 403，不切换账号、不返回旧快照，也不会把作品误记为下架。保留请求时间和 Ray ID，向上游确认接入条件。切换域名前须从目标 Worker 实测榜单、详情和图片。

### 多账号授权池

在一体站或独立 API 中设置单个服务端密钥 `PIXIV_TOKEN_POOL`。内容为 JSON 数组，每项对应一个独立授权。以下均为占位符。

```json
[
  { "id": "primary", "refreshToken": "<授权 A 的初始刷新凭据>" },
  { "id": "temporary", "accessToken": "<授权 B 的短期访问凭据>" }
]
```

- 支持 1 到 16 项，ID 与凭据都不能重复。不要与单账号 `PIXIV_ACCESS_TOKEN` 或 `PIXIV_REFRESH_TOKEN` 同时设置。仅使用访问凭据时无需客户端密钥。需要自动刷新时，在一体站构建前设置 `PIXIVIZ_SECRETS=PIXIV_TOKEN_POOL,PIXIV_CLIENT_ID,PIXIV_CLIENT_SECRET,PIXIV_HASH_SECRET,TOKEN_ENCRYPTION_KEY`，其他已启用的密钥名称也要保留。密钥值单独交给 Worker。独立 API 的 SQLite 卷会在首次使用时生成本地加密密钥，也可通过环境显式提供。
- 账号按健康状态轮询。只有明确的授权失效才允许在同次请求中尝试另一个账号一次。内容拒绝、删除、网络失败都不会触发切号。429 会暂停整个池，按上游 `Retry-After` 等待，缺失时默认 60 秒。D1 或 SQLite 在实例间共享冷却期限。
- 把既有单账号纳入池时保留相同的客户端、初始刷新凭据、数据库和加密密钥，以复用最近一次成功的轮换。增删成员时更新整个密钥数组。移除成员后妥善撤销旧授权，旧密文在确认不再需要后单独清理。
- 旧版 Egg 服务的请求路径和每 45 分钟的定时任务都可能触发轮换。先核对 Redis 中短期访问授权是否仍有效。可以用仅含短期授权的隔离配置验证 `PIXIV_MODE=app`，配合 `API_STORAGE=off` 运行 `npm run smoke -- --api http://127.0.0.1:5173 --require-live-app`，将地址换成隔离实例地址。该选项会拒绝来自访客接口或缓存的结果，并检查图片和搜索等接口。正式交接前，暂停同一账号所有旧刷新写入者并等在途请求完成，核对持久卷中最新的刷新凭据。不要让两套独立数据库同时接管相同授权，也不要把密钥写入公开配置、仓库、日志或命令历史。

## 公开接口

所有路径使用 GET，也支持 HEAD 和 OPTIONS。除健康检查外，分页从 1 开始。搜索响应使用 `private, no-store`。参数按路由校验，错误形如 `{"error":"filtered","sensitive":true}`，不回显上游原文。

| 路径                     | 查询参数                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `/v1/ping`               | 无                                                                                                                       |
| `/v1/illust/rank`        | `mode`、`date=YYYY-MM-DD`、`page`。支持 `day`、`week`、`month`、`day_male`、`day_female`、`week_rookie`、`week_original` |
| `/v1/illust/detail`      | `id`                                                                                                                     |
| `/v1/illust/related`     | `id`、`page`。第一页用 `local=1` 启用[本地推荐](storage.md)                                                              |
| `/v1/illust/search`      | `word`、`target=text/tag/exact`、`page`                                                                                  |
| `/v1/user/detail`        | `id`                                                                                                                     |
| `/v1/user/illusts`       | `id`、`page`                                                                                                             |
| `/v1/user/search`        | `keyword`、`page`。`local_only=true` 表示仅查本地收录                                                                    |
| `/v1/ugoira/meta`        | `id`。先核对作品和类型，再读取有界帧列表和 ZIP 地址                                                                      |
| `/v1/search/suggestions` | `keyword`                                                                                                                |

列表使用 `has_more` 指示分页，保留原始排名，过滤后单页数量会变化。兼容旧榜单的 `pageSize` 参数，上游实际页长由提供方决定。`X-Pixiviz-Source` 标明 `app`、`web`、`catalog` 或合并源，`X-Pixiviz-Cache` 表示 `hit`、`miss`、`stale`、`off`、`budget`（达到[快照日限额](storage.md)）或 `write-failed`。请对写入失败、503、429 监控计数，避免在日志中保存完整 URL、请求体和密钥。

## 搜索与索引

站点允许抓取页面，让搜索引擎读取 `noindex`。画师详情、作品详情、作品搜索和画师搜索在 HTML 和 HTTP 响应头中同时声明 `noindex`，站点地图不列出这些页面。搜索、联想和详情 JSON 也发送 `X-Robots-Tag: noindex`。收藏和历史页仍然只在浏览器加载个人记录，私有响应禁止缓存。

作品搜索、画师搜索和联想共用输入校验。关键词最多 100 个 UTF-16 码元，拒绝空白、纯不可见字符、控制字符和畸形文本。页面直达和浏览器提交都会先拦截强拦截词和旧词。联想还会拦截待审词。API 独立复核每次请求，先检查关键词和风险，再读快照。联想候选需要通过原文、翻译和分级检查。

浏览器不缓存搜索和联想结果，再次提交或返回结果页时重新请求。审核拒绝、必检未完成或撤回状态无法确认时，不展示旧结果。浏览器地址栏和访问日志仍可能包含搜索词，运维日志应排除完整请求路径和查询参数。

## 过滤顺序

1. 先核对响应、作品、画师、分页和动图元数据。作品必须有明确的公开分级依据。拒绝 R18、R18G、受限、隐藏、私有、遮罩、较高 sanity 等级、冲突标记以及风险内容分类。检索使用上游安全模式，并在响应端再次执行过滤。
2. Rust 词库处理原始标题、说明、作者、标签和翻译。截短或选取展示语言前检查完整字段，保留旧版特殊标签规则。详情不符合要求时返回 403，列表移除相应作品。对外仅输出白名单字段，作品 URL 必须匹配当前作品 ID。
3. 可选的决策模型仅能追加拒绝。通过筛查后才能进入快照和推荐库。明确受限的 ID 先写入独立的撤回表，同时删除对应卡片。读取旧列表时再次剔除，词库或模型策略改变后使用新的缓存键。客户端也会重验返回结构及文字。
4. 图片代理只接收 `/image/` 后的受限 pximg 文件路径。目标固定为 `i.pximg.net`，忽略客户端认证信息，拒绝自定义主机、路径跳转、外部重定向和非预期媒体类型。支持单段 Range、ETag 和流式传输，单文件上限 128 MiB。独立代理检查公开作品元数据；一体版也可以核对 D1 中最近通过的同一张预览。头像和背景有独立路径规范，不会拿头像编号当作品 ID。

筛查依据是上游分级和元数据，不能识别每一张误标图的实际像素。多个独立节点各自维护缓存和撤回状态。生产应统一部署词库、审核模式、并配置可信的镜像和节点。缓存、已经离线保存的预览和用户下载的原图有不同的生命周期。

## 更新词库

`moderation/lexicon/legacy.txt` 还原了旧仓库全部 12 项，`core/pixiv/words.json` 保留原始编码作为回归依据。`konsheng.txt` 选取 [Sensitive-lexicon 的固定版本](https://github.com/konsheng/Sensitive-lexicon/tree/68a595fb24d31bd9f882c081b4252443a69ac57b) 中两个相关词表的 127 项，许可见 [MIT 声明](../moderation/lexicon/konsheng.LICENSE)。另有中日英强拦截与待审词。更新时应检查许可、删除泛化词和专名误报，给普通风景、姓名、变体和风险标签都增加测试。

Rust 的构建脚本将四个词表合为 Aho–Corasick 自动机。WebAssembly 实例复用固定输入缓冲区。JS 进行 NFKC 和大小写归一化，Rust 折叠全角字符、零宽控制符及分隔符。超长输入拒绝处理。Workers 部署预编译模块，Node 和浏览器使用相同二进制。

```sh
toolchain=$(cat moderation/rust-toolchain)
rustup toolchain install "$toolchain" --profile minimal --target wasm32-unknown-unknown
rustup run "$toolchain" cargo test --locked --manifest-path moderation/Cargo.toml
npm run build:filter
npm run build:filter -- --check
npm test
```

修改 `core/safety/{filter,metadata}.ts` 或 `core/pixiv/{normalize,public}.ts` 后同样要执行 `npm run build:filter`。策略版本包含这四个文件和 Wasm 的摘要，确保收紧规则时缓存、推荐和离线预览使用新版本。

提交词表、测试、`filter.wasm` 和自动生成的 `version.ts`。构建脚本和 CI 使用 `moderation/rust-toolchain` 锁定的 Rust 版本做字节级核对。升级工具链后重新构建。若产物字节改变，策略版本也会变化，之前缓存的公开作品和缩略图会在下次读取时更新。更新许可时一并运行 `npm run notices`。

用 `npm run bench:filter` 可在本地对比 Rust/Wasm 和将同一词表逐项交给 JS `includes` 扫描。两者先做归一化并检查样本结论是否一致。Apple Silicon 上 Node 26.13.1 的一次试验中，267 个去重词条、每轮 4 万个合成字段、7 轮中位数分别为 162.2 毫秒和 590.2 毫秒。前者包括编码和写入 Wasm 内存的时间。该结果不能直接用于推算线上吞吐或判断审核准确率。

## OpenRouter

默认 `DECISION_MODE=auto`。没有 `OPENROUTER_API_KEY` 时只运行本地规则。有密钥且未显式指定 `DECISION_MODEL` 时，采用下表中的分级审核，联合识别成人色情、未成年剥削、血腥猎奇与中国政治敏感内容（含中英日隐语与谐音变体）。生产可显式设置 `DECISION_MODE=tiered`，这样缺少密钥会停止提供需要审核的数据。建议另外配置独立的 `RISK_HASH_KEY`。

| 场景                                             | 优先使用的免费决策模型                                                              | 免费额度不足时                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 作品、画师、联想结果、动图对应作品和普通搜索抽检 | [Decider Flash V1.3](https://openrouter.ai/perplexity/pplx-decider-flash-v1.3:free) | 保留本地拦截和已有拒绝。未完成增强审核的作品页不写快照与推荐库，标记 `no-store`      |
| 含待审词的搜索                                   | [Decider V1.3](https://openrouter.ai/perplexity/pplx-decider-v1.3:free)             | 允许付费时使用 [HY 4.1 Flash](https://openrouter.ai/tencent/hy4.1-flash)             |
| 风险分至少 6 或无法可靠确定风险的搜索            | Decider V1.3                                                                        | 允许付费时使用 [DeepSeek V4 Flash](https://openrouter.ai/deepseek/deepseek-v4-flash) |

- 两种免费模型调用 [Decisions API](https://openrouter.ai/docs/guides/features/decisions)，每批最多 40 条，按 [noul](https://openrouter.ai/docs/guides/features/decisions-schema) 概率逐项判断，达到 0.30 或拒答即拦截。付费兜底只接受[结构化输出](https://openrouter.ai/docs/guides/features/structured-outputs)的单条布尔判定，限制输入输出单价，保留 [ZDR](https://openrouter.ai/docs/guides/features/zdr) 和禁止数据收集的路由要求。
- 只有本地免费配额耗尽或上游明确报告免费模型限额时才进入下一档。共享数据库记录冷却时间。普通限流、账户限制、鉴权失败、断网、响应异常和拒答均不会触发付费。必检搜索的关键词和结果都要通过审核，额度不足时不返回仅经本地审核的结果。必检无法完成时返回 503，不能通过缓存或换节点跳过。已拒绝内容返回 403。
- `DECISION_MODE=off` 关闭远程审核。`required` 强制每批审核成功，未指定模型时使用免费的 Decider V1.3。`auto` 下显式指定 `DECISION_MODEL` 保留严格的单模型行为，可能计费。显式 `tiered` 使用固定的分级模型。
- 搜索先检查强拦截和旧词。普通搜索默认抽检 2%，`DECISION_SAMPLE` 可调。风险分 1、3、6 分别把概率提升至至少 15%、50%、100%。待审词必检。强拦截直接拒绝并增加风险计数，模型判定风险的查询也会增加分数。风险值按 30 分钟窗口重新计算。联想输入不直接发给模型，也不为逐键输入累加风险。
- D1 或 SQLite 中使用窗口化 HMAC 标识，默认依据请求来源地址，多个使用同一出口的访客可能相互影响。传给模型前遮蔽链接、邮箱、长数字和部分账号。不会主动附带来源地址、登录邮箱、历史或收藏。部分自由文本仍可能包含个人信息，启用外部服务前应向用户说明。
- `DECISION_DAILY_LIMIT` 默认每天 UTC 最多 600 个请求，包含失败请求。分级模式另有两个上限。`DECISION_FREE_DAILY_LIMIT` 默认 1000 次，免费决策每分钟合计最多 20 次，实际可用量以 [OpenRouter 配额](https://openrouter.ai/docs/api_reference/limits) 为准。`DECISION_PAID_DAILY_LIMIT` 默认为 0，只有明确设置正数才允许必检使用付费兜底。总上限永远优先。每个独立数据库各自计数，多节点应另外设置密钥金额上限。
- Docker 合并部署通过私有网络的 8081 端口让图片代理核对 API 撤回表。只发送作品编号，未命中仍须核对 Pixiv 的公开分级。禁止公开此端口。独立部署需要配对时在 API 设置 `WITHDRAWAL_CHECKS=1`，在图片代理设置 `WITHDRAWAL_ORIGIN=http://api:8081` 并确保私网可达。单独部署的图片代理未配置此变量时仍使用公开分级核对。
