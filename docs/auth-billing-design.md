# littlelittlecloud 统一认证与计费设计文档

2026年12月24日 · @BigMiao · 状态：待审核 · 本文档以 `littlelittlecloud-platform` 仓库中的版本为准

## 背景与目标

结论：新建两个内部服务——`auth.littlelittlecloud.com`（认证）和 `billing`（计费），先供新服务使用，再把 Agent Space 系列三个应用迁移过去。迁移时每个已连接的 MCP 客户端需要重新授权一次。

现在 Agent Space、Baby Log、Machine Space 是同一份代码部署的三个独立 Worker，各有一套用户库、OAuth 存储和计费数据。同一个人在三个产品里是三个账号、三份余额。接下来还要上线 `llm.` 和 Jade Shop，并接入支付；如果不先抽离，每个新服务都要再写一遍认证和计费。

**目标**

- 所有服务共用一个认证服务器和一张用户表，一个人只有一个账号。
- 所有服务共用一个计费服务，支付只接一次。
- 迁移对用户的影响限于：每个 MCP 连接重新授权一次，网页重新登录一次；空间、成员和业务数据不变。
- 每一步都能按产品灰度、能回滚。
- 新建私有 monorepo `littlelittlecloud-platform`，放 auth、billing、llm 网关和共享的接口定义；`agent-space` 保持公开，不改名、不改造。

**非目标**

- Stock 500 不在范围内，继续使用自己的 `stock500-auth`。
- 本期不做身份属性（角色、组）。`llm.` 的白名单放在它自己的网关里，三个应用迁移完成后再考虑。
- 不保证已连接的 MCP 客户端不掉线。目前一共 27 个连接，为它们兼容旧 token 不划算。
- 不迁移计费历史。现有点数都是免费额度，按规则重新发放。
- 不把 `agent-space` 改造成 monorepo，不转私有，不改名。三个产品迁移完成后再评估是否合并进 `littlelittlecloud-platform`。
- 不支持他人部署 Agent Space。`agent-space` 公开只是为了使用免费的 GitHub Actions。

## 现状

littlelittlecloud.com 下有 6 个正式上线的服务，全部部署在 Cloudflare Workers 上。只有 Agent Space 系列在技术上相关，而且三者在认证和计费上也是各管各的。

| 服务 | 域名 | Worker | 认证 | 计费 |
| --- | --- | --- | --- | --- |
| 个人主页 | littlelittlecloud.com | `littlelittlecloud` | 无 | 无 |
| Agent Space | agentspace. | `agent-space` | 自有 Better Auth + OAuth | 自有点数和计量 |
| Baby Log | feed. | `agent-space-feed` | 自有 Better Auth + OAuth | 自有点数和计量 |
| Machine Space | machine. | `agent-space-machine` | 自有 Better Auth + OAuth | 自有点数和计量 |
| Stock 500 | stock500. | `stock500-auth` | 自有 Better Auth + OAuth（含 Google/GitHub 登录） | 权益表 |
| rest | rest. | `littlecloud-rest` | 无登录 | 无 |

**Agent Space 系列的部署方式**

- 三个 Worker 版本都是 v0.30.1，表结构完全一致，靠环境变量 `SPACE_TYPES`（`app` / `feeding` / `machine`）区分产品。
- 各自绑定独立的 D1（`DB`）、独立的 `OAUTH_KV`、独立的通知队列和 VAPID 密钥，每个 Worker 都有自己的 `BETTER_AUTH_SECRET`。
- 部署走 GitHub Actions（`deploy.yml`、`pr.yml`、`msc.yml`），不是 Cloudflare 的 Git 集成。
- 三者是各自独立的 OAuth issuer，`/authorize`、`/oauth/token`、`/oauth/register` 都挂在各自的域名下，登录方式都是邮箱验证码。
- 共用的只有 R2 存储桶 `agent-space-blobs` 和发件地址 `noreply@agentspace.littlelittlecloud.com`。
- Baby Log 和 Machine Space 是 2026-12-17 从 Agent Space 拆出来的（PR #145，`scripts/split-sites.mjs`）。用户和用量是复制过去的，所以三个库最早的用户创建时间精确到秒一致；旧地址靠 `space_moved` 表跳转。

**已下线但 Cloudflare 上仍有残留的资源**

- Worker：`commercekeep`、`seo-email-mvp`、`llm-bootstrap`。
- D1：`shop-mcp` 和 `shop-mcp-preview`。
- Jade Shop（`jade-eshop`）正在开发，但已经可以从公网访问。

## 目标架构

目标架构分三层：最上面是对外产品，中间是 auth 和 billing 两个内部服务，Stock 500 和 rest 不接入。新服务先接入，Agent Space 系列之后把认证和计费一起迁过来。

*Diagram: auth 和 billing 成为所有服务共用的内部层 (目标架构 · 内部服务层与接入顺序)*

新服务 · 先接入\
llm. · 仅内部 · 网关白名单\
Jade Shop · 开发中\
Agent Space 系列 · 之后迁移\
Machine Space · 第 1 批 · 3 用户\
Baby Log · 第 2 批 · 10 用户\
Agent Space · 第 3 批 · 16 用户\
先接入\
之后迁移（认证 + 计费）\
内部服务 · 规划中\
auth.littlelittlecloud.com · 认证 · 签发按资源区分的 token · 唯一用户库，从 Agent Space 导入\
billing · 计量事件 · 余额 · 账本 · 价格表 · 支付只接在这里；依赖 auth 的 user\_id\
不接入 auth / billing\
Stock 500 · 保留自有 stock500-auth，不在范围内\
rest · 无登录，暂不接入

实线箭头是第一批接入，虚线箭头是之后的迁移；内部层的公开部分只有 auth 的登录和 OAuth 端点，其余接口都只通过 Service Binding 调用。

**职责边界**

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| auth | 你是谁：登录、用户库、OAuth 授权、签发和校验 token | 业务授权（空间成员、白名单、额度） |
| billing | 付费主体、余额、账本、价格表、权益、支付 | 判断某个操作是否需要付费、额度不足时的处理 |
| 各产品 | 业务数据、业务授权、产生计量事件 | 用户存储、支付 |

授权页横跨两边：auth 负责登录和页面，产品负责提供可选的空间并创建连接，见“授权页与连接”。

原则：事实放在内部服务（这个人是谁、余额多少），规则放在各产品（谁能进这个空间、`llm.` 允许谁用）。

**关键决策**

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| issuer | 统一为 `https://auth.littlelittlecloud.com` | 新服务直接使用；旧应用按产品切换，切换后重新授权 |
| 用户表 schema | 与 Agent Space 的四张 Better Auth 表完全一致 | 导入后 ID 不变，除 1 个冲突用户外无需重映射 |
| 首批用户 | 导入三个库按邮箱去重后的 18 人，保留原 ID | 避免另外 2 人先在新服务注册而得到新 ID |
| 已有 MCP 连接 | 切换时重新授权一次，不兼容旧 token | 只有 27 个连接、最多 8 个用户；省掉双重校验、刷新换发和旧端点转发 |
| 授权页 | 页面在 auth，空间列表和连接记录由产品提供 | auth 不保存业务数据，产品不经手登录 |
| 内部用户白名单 | 放在 `llm.` 网关，按 user\_id | 目前只有一个内部服务；身份属性等迁移完成后再放进 auth |
| billing 时机 | 在 auth 之后、接入支付之前 | 依赖统一 user\_id；现在的点数都是免费额度，无兼容包袱 |
| 迁移顺序 | Machine Space → Baby Log → Agent Space | 按连接数从少到多灰度 |
| Stock 500 | 不在范围内 | 没有外部用户，保留现状 |
| 仓库 | 新服务进新建的私有仓库 `littlelittlecloud-platform`；`agent-space` 保持公开、维持现状 | auth 和 billing 不依赖改造旧仓库；`agent-space` 公开可继续免费使用 CI；三个线上产品的部署流程不动 |
| Agent Space 认证方式 | 迁移后直接依赖 `auth.` 和 billing，不保留内置模式 | 不支持他人部署，无需兼容自部署 |

## auth 服务设计

`auth.littlelittlecloud.com` 是唯一的认证服务器和权威用户库：它只回答“你是谁”，签发绑定到具体资源的 token；“你能做什么”由各服务自己决定。

**部署**

- 新建 Worker `auth`，绑定域名 `auth.littlelittlecloud.com`。
- 绑定：D1 `auth`、KV `OAUTH_KV`（OAuth 客户端、grant、token）、`EMAIL`（发验证码）、`BETTER_AUTH_SECRET`，以及指向各产品的 Service Binding（授权页用）。
- 技术栈与 Agent Space 一致：Better Auth 负责用户和会话，`@cloudflare/workers-oauth-provider` 负责 OAuth。auth 用它的 `OAuthAuthorizationServer`，每个产品登记为一个 resource；产品端用 `OAuthResourceServer`。旧的三个 `OAUTH_KV` 不读取、不迁移。
- 有效期沿用库的默认值（现在的代码也没有覆盖）：access token 1 小时，refresh token 30 天，客户端注册 90 天。
- preview：单独的 Worker、D1、KV 和 secret，与现有三个站点一致。PR 预览的域名每次不同（`pr-<n>-…workers.dev`），不能逐个登记为 resource 和回跳地址，因此 PR 预览继续用内置的邮箱密码登录，与 auth 的联调在固定域名的 preview 环境做。

**数据库 schema**

只包含 Better Auth 的四张表，DDL 从 Agent Space 原样摘出，作为 `auth` 的 `0000_init.sql`。不含空间、喂养记录等业务表。

| 表 | 字段 | 约束 |
| --- | --- | --- |
| `user` | id, name, email, email\_verified, image, created\_at, updated\_at | email 唯一 |
| `account` | id, account\_id, provider\_id, user\_id, access\_token, refresh\_token, id\_token, 两个过期时间, scope, password, created\_at, updated\_at | (provider\_id, account\_id) 唯一；user\_id 外键级联删除 |
| `session` | id, expires\_at, token, created\_at, updated\_at, ip\_address, user\_agent, user\_id | token 唯一；user\_id 外键级联删除 |
| `verification` | id, identifier, value, expires\_at, created\_at, updated\_at | identifier 有索引 |

字段为 snake\_case，时间为 Unix 秒（Drizzle `integer` timestamp）。为保持和 Agent Space 一致，本期不给 `user` 表加任何字段；以后需要的身份属性另建表。

**首次导入用户**

- 导入三个库按邮箱去重后的 18 人：Agent Space 的 16 人，加上只在 Baby Log 和只在 Machine Space 的各 1 人。`id` 和 `created_at` 原样保留。
- 1 个用户在 Agent Space 和 Baby Log 的 ID 不同，以 Agent Space 的为准；Baby Log 里的旧 ID 在切换当天改写。
- `account` 在三个库中都为空，无需导入。
- 不导入 `session` 和 `verification`：会话 cookie 绑定在各产品域名上，换域名后无效；验证码是临时数据。

**导入后到迁移完成前的新用户**

- auth 提供“按邮箱取得或创建用户”的对内接口。从 auth 上线起，三个产品创建新用户前先向它取 ID，再写入本地 `user` 表。
- 这样无论用户先在哪个产品注册，都只有一个 ID，不会再产生新的冲突。

**产品库里的用户行**

- 产品库的成员关系、活动记录等表都有指向 `user` 的外键，成员列表也要显示邮箱，所以产品库保留本地 `user` 表，作为 auth 的副本。
- 用户第一次带着 auth 的身份访问某个产品时，产品按 `id` 创建或更新本地行。
- 邮箱和名字以 auth 为准，每次网页登录时更新副本。
- 删除账号由 auth 发起，通知各产品删除本地数据；全部成功后再删 auth 里的用户。

**对外接口（公开）**

- 登录页 `/login`：邮箱 6 位验证码。
- OAuth：`/authorize`、`/oauth/token`、`/oauth/register`、`/.well-known/oauth-authorization-server`。
- issuer：`https://auth.littlelittlecloud.com`。

**对内接口（仅 Service Binding）**

- 校验 token：返回 user\_id、client\_id、audience、scope、props、过期时间。
- 按 user\_id 查用户基本信息；按邮箱取得或创建用户。
- 撤销 grant。
- auth 本身有公开域名，所以这些方法通过 `WorkerEntrypoint` 的 RPC 暴露，不能写成 HTTP 路由，否则公网也能访问。

**网页登录**

- 各产品的网页是 auth 的第一方 OAuth 客户端：未登录时跳到 auth，登录后带授权码回来，产品设置自己域名下的会话 cookie。第一方客户端跳过授权确认页。
- 从 auth 退出不会自动退出各产品，第一版接受这一点。

**授权页与连接**

现在的授权页除了确认，还要让用户选择“全部空间”或某一个空间，在产品库写入 `agent_connection`，并把 `connectionId` 和 `spaceId` 放进 token 的 props。空间和连接都是业务数据，迁移后分工如下：

1. auth 完成登录，根据 `resource` 参数确定是哪个产品。
2. auth 通过 Service Binding 向该产品取这个用户可选的空间，并显示授权页。`/mcp/spaces/<id>` 形式的 `resource` 归到 `/mcp`，同时预选该空间，沿用现有行为。
3. 用户同意后，auth 请产品创建连接；产品检查成员关系，写入 `agent_connection`，返回 props（`userId`、`connectionId`、`clientName`、`spaceId`）。auth 原样存入 grant，不解释其内容。
4. 授权码兑换成功后，auth 通知产品激活该连接；没有兑换的连接不显示，与现在一致。
5. 用户在产品里撤销连接时，产品先标记 `revoked_at`（每次 MCP 调用都会检查，立即生效），再请 auth 撤销对应的 grant。

没有空间概念的服务（如 `llm.`）不提供第 2 步的接口，授权页只显示确认。auth 与产品互相绑定，首次部署时先部署不带绑定的一方。

**安全要求**

- token 按资源区分 audience（RFC 8707 resource 参数）。签给 Jade Shop 的 token 在 `llm.` 上无效，反之亦然。
- 会话 cookie 只设在 `auth.littlelittlecloud.com`，不设成 `.littlelittlecloud.com`，避免所有子域名（包括开发中的站点）都能读到。

## llm 服务接入

`llm.littlelittlecloud.com` 是只对内部用户开放的 Qwen 推理服务：用户通过 `auth.` 登录，谁能使用由 `llm.` 自己的网关根据白名单决定。

**部署**

- 模型运行在 GPU 机器上，通过 Cloudflare Tunnel 接入，GPU 机器本身不直接暴露在公网。
- 前面放一个 Worker 作为认证网关：校验凭证、检查白名单、限流、计量，然后转发给 Tunnel。

**白名单**

- 存在网关自己的 D1 或 KV 里，按 `auth.` 的 `user_id` 记录，不按邮箱记录。
- 增删名单只改网关，不影响 `auth.`。
- 以后内部服务多了，再把“内部成员”作为组放进 `auth.`，网关改为按组判断。

**两种凭证**

| 凭证 | 给谁用 | 签发方 | 校验方式 |
| --- | --- | --- | --- |
| 个人 API key | OpenAI 兼容 SDK、Cursor、命令行工具 | 网关：用户先通过 `auth.` 登录到网关的 key 管理页，确认在白名单后生成 | 网关查自己的存储，可吊销 |
| OAuth access token | 支持 MCP 或 OAuth 的 agent 客户端 | `auth.`，audience 为 `https://llm.littlelittlecloud.com`（必须是完整的 https 地址） | 网关通过 Service Binding 交给 `auth.` 校验，再查白名单 |

推理是长时间的流式输出，只在请求开始时校验一次。

**计量**

- 每次请求结束后，网关按单次事件上报输入和输出 token 数，带幂等键，格式见 billing 一节。
- 在 billing 服务建好之前，网关先只做配额和用量统计，事件格式提前按 billing 的规范来定。

## billing 服务设计

billing 必须在接入支付之前建好：现在的点数全部是免费额度，重新设计不涉及退款或财务责任；支付只接在 billing 上，所有产品共用。

**职责划分**

| 归属 | 内容 |
| --- | --- |
| 各服务（计量） | 只有服务自己知道发生了什么：产生带幂等键的单次用量事件；决定额度不足时怎么处理 |
| billing（计费） | 付费主体和余额、价格表、只追加的账本、按天汇总、权益、充值和支付 |

**付费主体**

- Agent Space 现在由空间所有者付费。billing 支持“用户”和“空间”两种付费主体，都以 `auth.` 的 `user_id` 为最终归属。
- 因此 billing 依赖统一用户 ID，必须排在 `auth.` 之后。Agent Space 先接 billing、后迁 auth 也成立，因为它的用户 ID 与 auth 一致。

**计量事件**

各服务通过 Cloudflare Queue 发送单次事件，按天汇总在 billing 内部完成，不让各服务自己先汇总。事件字段：

- `idempotency_key`：服务生成，billing 据此去重。
- `service`、`meter`、`quantity`、`occurred_at`。
- `payer`：付费主体（用户或空间）。
- `actor_user_id`、`space_id`（可选）：用于展示“哪个空间花了多少”。

两种计量项不是单次事件：

- `storage_byte_days`：各服务每天为每个空间上报一次当前存储量，幂等键为 `<service>:<space_id>:<day>`。
- `app_days`：由 billing 从 `runs` 推出，某空间当天有运行即计 1，服务不上报。

**价格表第一版**

沿用 Agent Space 现有的 11 种计量项，单价从代码搬到 billing 里集中管理，再加上 `llm.` 的 token 计量：

- 应用运行：`app_days`、`runs`、`run_ms`、`fetches`
- 状态存储：`state_writes`、`storage_byte_days`（文件加应用状态；`state_bytes` 只是计算它的输入，不单独计价）
- 图片：`image_transforms`
- Machine Space：`machine_calls`、`machine_do_messages`、`machine_do_seconds`、`desktop_seconds`
- LLM（新增）：输入 token、输出 token

其中 `fetches`、`machine_calls`、`machine_do_messages`、`machine_do_seconds` 目前只记录、不收费。现有单价都是草案，收费前要按生产数据重新定。

**余额与账本**

- 每个付费主体用一个 Durable Object 管理余额的加减，保证强一致，不会并发重复扣费。
- 账本只追加，落到 D1：发放（grant）、扣费（usage）、充值（topup）、调整（adjustment）。余额可以随时从账本重算核对。
- 贵的操作（如 `llm.` 推理）先预扣再结算：开始前冻结预估额度，结束后按实际用量结算。
- `starter` 额度 200 美分由 billing 发放：第一次遇到某个 user\_id 时写入一条 `starter:<user_id>` 的 grant，重复请求不会多发。auth 和各产品都不参与，Agent Space 现有的注册钩子在切换后删除。

**billing 不可用时**

- 用量事件走 Queue，billing 恢复后补记，不丢失。
- 便宜的操作（如应用运行）放行，并记录日志；现在的余额判断本来就缓存几分钟，允许少量超额。
- 贵的操作（如 `llm.` 推理）预扣失败就拒绝。

**对内接口（仅 Service Binding）**

- 查询余额和权益。
- 预扣和结算。
- 用量汇总（按付费主体、按空间、按天），供各产品的用量页面展示。

**支付**

只在 billing 上接入（例如 Stripe）。支付回调写入账本一条 `topup` 记录，各产品不接触支付。

## 仓库与代码组织

新服务放进新建的私有仓库 `LittleLittleCloud/littlelittlecloud-platform`，它从第一天起就是 monorepo，因为 auth、billing 和网关会经常一起改。`agent-space` 保持公开、不改名、不改造，三个线上产品的部署流程不动。

**两个仓库**

| 仓库 | 可见性 | 内容 | 部署 |
| --- | --- | --- | --- |
| `littlelittlecloud-platform`（新建） | 私有 | `services/auth`、`services/billing`、`apps/llm-gateway`、`packages/contracts`、`docs/` | 每个 Worker 独立部署 |
| `agent-space`（现有） | 公开 | Agent Space 代码，继续部署 agentspace / feed / machine 三个 Worker；msc；Claude 插件 | 现有 `deploy.yml` 和 `v*` tag 不变 |

**目录结构（`littlelittlecloud-platform`）**

```
services/
  auth/
  billing/
apps/
  llm-gateway/
packages/
  contracts/          # token 校验客户端、计量事件 schema、用户表 schema
docs/
  auth-billing-design.md
HANDOFF.md
```

**工具链（`littlelittlecloud-platform`）**

- pnpm workspaces + Turborepo，`packages/contracts` 按 workspace 引用。
- 每个 Worker 保留自己的 `wrangler` 配置；CI 按目录过滤，只部署有改动的服务，各服务独立发版、独立回滚。
- 生产发布的 tag 按服务加前缀：`auth-v*`、`billing-v*`、`llm-gateway-v*`。
- 私有仓库在 GitHub Free 方案下每月有 2,000 分钟免费 Actions 额度，这几个 Worker 的构建很快，预计够用。如需完全免费，可以改用 Cloudflare Workers Builds 部署，它支持私有仓库。

**跨仓库的接口定义**

- `packages/contracts` 是唯一来源：token 校验结果的类型、计量事件的 schema、用户表 schema。
- 初期在 `agent-space` 里放一份副本（例如 `src/platform-contracts/`），文件头注明来源和版本号。改动时两边同步；内容不多，暂不发布成包。
- 产品接入 auth 和 billing 时要改两个仓库、分两次发布：先发布 platform 侧（新接口向后兼容），再发布 `agent-space`。

**`agent-space` 侧的约束**

- 迁移后直接依赖 `auth.` 和 billing，内置的 Better Auth 和点数逻辑在三个 Worker 切换并稳定 30 天后删除。不保留“内置 / 外部”两种模式。
- issuer 地址、billing 的 Service Binding 写在各自的 `wrangler` 配置里，不硬编码在代码里，这样 preview 环境可以接测试用的 auth。
- 仓库是公开的：Cloudflare 资源 ID、用户数据、价格和白名单、内部设计文档都只放在 `littlelittlecloud-platform`，不进 `agent-space`。
- 首页和 README 里“以 MIT 协议开源、可自行部署”的说法与“不支持他人部署”不符，要一起更新。是否把 `LICENSE` 从 MIT 换成源码可见类协议（如 PolyForm Strict、BSL）见待决问题；GitHub Actions 的免费额度只看仓库是否公开，与协议无关。已以 MIT 发布的历史版本仍是 MIT。

**落地步骤**

1. 用户在 GitHub 新建空的私有仓库 `LittleLittleCloud/littlelittlecloud-platform`。
2. 提交本文档和 `HANDOFF.md`，建立 pnpm workspace、Turborepo 和按目录过滤的 CI。
3. 新建 `packages/contracts` 和 `services/auth`，进入迁移计划第 1 阶段。
4. 产品接入时，在 `agent-space` 加入 contracts 副本和对 `auth.`、billing 的调用。

**什么时候再合并**：三个产品迁移完成后，如果经常要同时改两边，再把 `agent-space` 连同历史并入 `littlelittlecloud-platform`。那时内置认证和计费代码已经删除，要搬的更少；是否转私有到时再单独决定。

## 迁移计划

分五个阶段推进：先建 auth，让新服务接入；再建 billing；最后把三个应用逐个迁过去，顺序是 Machine Space、Baby Log、Agent Space。

**阶段与验收条件**

1. **上线 auth。** 建 Worker 和 D1，导入去重后的 18 个用户，三个产品的新用户改为向 auth 取 ID。验收：用导入的账号能登录，能完成一次完整的 OAuth 授权。
2. **新服务接入。** `llm.` 网关和 Jade Shop 使用 `auth.` 作为 issuer。验收：两者能各自拿到只对自己有效的 token；非白名单用户无法使用 `llm.`。
3. **上线 billing。** 先只接 Agent Space：它改为向 billing 发送用量事件、查询余额。验收：Agent Space 的余额判断全部来自 billing，按天汇总与旧表核对一致。
4. **接入支付。** 只接在 billing 上。
5. **三个应用迁移到 auth。** 按 Machine Space、Baby Log、Agent Space 的顺序，每个产品跑稳几天再进行下一个。Baby Log 和 Machine Space 的点数在这一步并入 billing。

**切换方式：每个连接重新授权一次**

不兼容旧 token。某个产品切换后：

- `/mcp` 只接受 auth 签发的 token，旧 token 得到 401。
- `/.well-known/oauth-protected-resource` 的 `authorization_servers` 改为 `https://auth.littlelittlecloud.com`，客户端据此重新注册并请用户授权。
- 旧的 `/authorize`、`/oauth/token`、`/oauth/register` 停用。
- 网页用户重新登录一次。

用户要做的是：在每个客户端里重新连接，用邮箱验证码登录，再选一次空间。空间、成员和业务数据不受影响。

- **按连接计，不按人计。** 一共 27 个连接，最多涉及 8 个用户。
- **无人值守的 agent 会停住**，直到有人授权。
- **个别客户端可能不会自动弹出授权**，需要删除连接后重新添加。切换前用 Claude、ChatGPT、Codex、GitHub Copilot 等实际在用的客户端各测一次，把操作步骤写进通知。
- **提前通知。** 切换前给有生效连接的用户发邮件，说明时间和步骤；该产品同时切换 billing 时，一并告知用量从零开始计。

**切换当天（每个产品）**

1. 核对本地 `user` 与 auth：`id` 和 `email` 都应一致；不一致的人工确认，不自动覆盖。
2. 切换 Baby Log 时，把那 1 个冲突用户的旧 ID 在所有引用它的表里改写为统一 ID。漏掉的话，该用户重新登录后会看不到自己的空间。先在 preview 上演练。
3. 打开该产品的 auth 开关。
4. 把旧的 `agent_connection` 标记为已撤销，整批使用同一个 `revoked_at`，避免新旧连接重复显示，回滚时也能按它恢复。

**计费数据迁移**

- 不迁移历史用量，从迁移日开始重新计量。拆分前的历史在三个库里被复制过（12/13 到 12/16），直接相加会重复计算。
- 不迁移点数余额，给每个统一后的用户重新发放一笔 `starter` 额度。
- 迁移日从 R2 和应用状态重新扫描当前存储量，作为 `storage_byte_days` 的起点。
- 应用代码里的余额判断切到 billing 之前，必须先确认 billing 已给现有用户发放 `starter`，否则用户会被判定余额为零。
- 旧计费表保留只读一个月左右，再清理。

**灰度与回滚**

- 每个产品一个开关，决定用内置认证还是 auth。先切 Machine Space（3 个连接、1 个用户），稳定几天后再切下一个。
- 回滚就是关开关，并恢复那批 `agent_connection`。没有过期的旧 token 随即恢复可用；切换后才重新授权的客户端要再授权一次。
- 旧 `OAUTH_KV` 和内置 Better Auth 在产品稳定 30 天后删除。旧 refresh token 的有效期就是 30 天，之后保留也没有回滚价值。
- billing 的切换同样按产品进行，切换前后核对一周的按天汇总。

## 风险与待决问题

用户规模小（去重后 18 人），数据合并本身风险低。迁移时连接会断开一次，这是已接受的代价；主要风险是用户不知道要重新授权。

**风险**

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 切换时 MCP 客户端断开（已接受） | 27 个连接各需重新授权一次，无人值守的 agent 会停住 | 提前通知；实测常用客户端；按产品切换 |
| 1 个用户在 Agent Space 和 Baby Log 中 ID 不同 | 该用户重新登录后看不到 Baby Log 里的空间 | 切换当天把旧 ID 改写为统一 ID，先在 preview 演练 |
| 拆分前用量历史被复制 | 直接合并会重复计算 12/13–12/16 的用量 | 不迁移历史，从迁移日重新计量 |
| 余额判断切换早于额度发放 | 用户被判定余额为零、应用停止 | 先在 billing 发额度，再切换应用代码 |
| 三个应用共用 R2 桶 `agent-space-blobs` | 任一 Worker 在权限上都能读写其他产品的文件 | 本期不改；记录为后续事项 |
| 切换后回滚 | 已重新授权的客户端要再授权一次 | 先切连接最少的 Machine Space；旧 KV 保留 30 天 |
| auth 不可用 | 所有产品无法登录，MCP 调用也无法校验 token | auth 独立发布、改动从简；先在 preview 验证 |
| 两个仓库的接口定义不同步 | 产品和 auth / billing 对 token 或计量事件的理解不一致 | contracts 只在 platform 维护，`agent-space` 的副本注明版本号；platform 侧接口保持向后兼容，先于产品发布 |

**待决问题**

- [ ] Jade Shop 是否需要用户登录？如果只是游客下单，第 2 阶段只接 `llm.`。
- [ ] rest 是否会加登录？目前计划不接入。
- [ ] 支付服务商选哪家（例如 Stripe），以及第一批收费的产品和计量项。
- [ ] `agent-space` 的 `LICENSE` 是否从 MIT 换成源码可见类协议（如 PolyForm Strict、BSL），以配合“不支持他人部署”。
- [ ] `littlelittlecloud-platform` 用 GitHub Actions 还是 Cloudflare Workers Builds 部署。
- [ ] 已下线服务的残留资源（`commercekeep`、`seo-email-mvp`、`llm-bootstrap` Worker，`shop-mcp` D1）何时清理。

## 附录：数据现状

以下数字为 2026-12-24 在 Cloudflare 上只读查询所得，邮箱只在浏览器内存中比对，未输出。

**Agent Space 系列用户与连接**

| 指标 | Agent Space | Baby Log | Machine Space |
| --- | --- | --- | --- |
| 用户（全部已验证） | 16 | 10 | 3 |
| 空间 | 6（app） | 2（feeding） | 2（machine） |
| 成员关系 | 9 | 10 | 3 |
| 生效中的 agent 连接 | 21（5 个用户） | 3（2 个用户） | 3（1 个用户） |
| OAuth KV：客户端 / grant / token | 17 / 18 / 1 | 2 / 3 / 2 | 1 / 3 / 1 |
| 会话 / 推送订阅 | 52 / 3 | 12 / 1 | 8 / 0 |
| starter 额度（笔数 / 合计） | 16 / $32 | 10 / $20 | 3 / $6 |

agent 客户端包括 Claude、Muse、Codex、GitHub Copilot、ChatGPT、Qoder Desktop。三个库的 `account` 表都为空，即全部使用邮箱验证码登录。

**跨库用户重复（按邮箱去重后共 18 人）**

| 出现在 | 人数 |
| --- | --- |
| 只在 Agent Space | 7 |
| Agent Space + Baby Log | 7 |
| 三个库都有 | 2 |
| 只在 Baby Log | 1 |
| 只在 Machine Space | 1 |

重叠的邮箱中，Agent Space 与 Baby Log 有 8 个 ID 相同、1 个不同；Agent Space 与 Machine Space 的 2 个全部相同。没有 ID 被分配给不同的邮箱。

**计费数据**

- 全部点数都是 `system` 发放的 `starter` 额度，每人 200 美分，没有付费充值，也没有扣费账本。
- 用量从 2026-12-01 开始记录，按天两层聚合：`usage_meter`（按空间）和 `owner_usage`（按付费主体），`usage_rollup` 记录每天是否已汇总。
- 实际产生用量的只有 1 到 2 个付费主体。
- Baby Log 和 Machine Space 的 `owner_usage` 在 12/13–12/16 完全一致（`runs` 4689、`run_ms` 93738、`machine_calls` 508），`machine_calls` 508 在三个库里都有，说明拆库时这段历史被复制。

**非迁移对象**

- Stock 500：2 个账号，均为内部账号，不在范围内。
- rest：无用户体系，计时器状态存在 Durable Object `RestTimer` 中。
