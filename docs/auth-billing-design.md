# littlelittlecloud 统一认证与计费设计文档

2026年12月24日 · @BigMiao · 状态：待审核

## 背景与目标

结论：新建两个内部服务——`auth.littlelittlecloud.com`（认证）和 `billing`（计费），先供新服务使用，再把 Agent Space 系列三个应用迁移过去，迁移过程中已连接的 MCP 客户端不掉线。

现在 Agent Space、Baby Log、Machine Space 是同一份代码部署的三个独立 Worker，各有一套用户库、OAuth 存储和计费数据。同一个人在三个产品里是三个账号、三份余额。接下来还要上线 `llm.` 和 Jade Shop，并接入支付；如果不先抽离，每个新服务都要再写一遍认证和计费。

**目标**

- 所有服务共用一个认证服务器和一张用户表，一个人只有一个账号。
- 所有服务共用一个计费服务，支付只接一次。
- 迁移期间已连接的 MCP 客户端不需要重新授权。
- 每一步都能按产品灰度、能回滚。
- 仓库 `agent-space` 改名为 `littlelittlecloud-platform`，作为所有服务的私有 monorepo。

**非目标**

- Stock 500 不在范围内，继续使用自己的 `stock500-auth`。
- 本期不做身份属性（角色、组）。`llm.` 的白名单放在它自己的网关里，三个应用迁移完成后再考虑。
- 不迁移计费历史。现有点数都是免费额度，按规则重新发放。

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
- 三者是各自独立的 OAuth issuer，`/authorize`、`/oauth/token`、`/oauth/register` 都挂在各自的域名下，登录方式都是邮箱验证码。
- 共用的只有 R2 存储桶 `agent-space-blobs` 和发件地址 `noreply@agentspace.littlelittlecloud.com`。
- Baby Log 和 Machine Space 是 11 月下旬从 Agent Space 拆出来的：三个库最早的用户创建时间精确到秒一致，库里有 `space_moved` 表。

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

原则：事实放在内部服务（这个人是谁、余额多少），规则放在各产品（谁能进这个空间、`llm.` 允许谁用）。

**关键决策**

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| issuer | 统一为 `https://auth.littlelittlecloud.com` | 新服务直接使用；旧应用迁移时按刷新换发过渡 |
| 用户表 schema | 与 Agent Space 的四张 Better Auth 表完全一致 | 导入后 ID 不变，迁移时无需重映射 |
| 首批用户 | 从 Agent Space 导入 16 人，保留原 ID | 另外两个库的重叠用户 ID 基本一致 |
| 内部用户白名单 | 放在 `llm.` 网关，按 user\_id | 目前只有一个内部服务；身份属性等迁移完成后再放进 auth |
| billing 时机 | 在 auth 之后、接入支付之前 | 依赖统一 user\_id；现在的点数都是免费额度，无兼容包袱 |
| 迁移顺序 | Machine Space → Baby Log → Agent Space | 按连接数从少到多灰度 |
| Stock 500 | 不在范围内 | 没有外部用户，保留现状 |

## auth 服务设计

`auth.littlelittlecloud.com` 是唯一的认证服务器和权威用户库：它只回答“你是谁”，签发绑定到具体资源的 token；“你能做什么”由各服务自己决定。

**部署**

- 新建 Worker `auth`，绑定域名 `auth.littlelittlecloud.com`。
- 绑定：D1 `auth`、KV `OAUTH_KV`（OAuth 客户端、grant、token）、`EMAIL`（发验证码）、`BETTER_AUTH_SECRET`、`CONSENT_SECRET`。
- 技术栈与 Agent Space 一致：Better Auth 负责用户和会话，`@cloudflare/workers-oauth-provider` 负责 OAuth。KV 格式因此与三个旧 `OAUTH_KV` 相同，迁移时可以直接读取。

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

- 从 Agent Space 的 D1 导入 `user` 表全部 16 行，`id` 和 `created_at` 原样保留。这是以后迁移时 ID 能对上的前提。
- `account` 在 Agent Space 中为空，无需导入。
- 不导入 `session` 和 `verification`：会话 cookie 绑定在 `agentspace.` 域名上，换域名后无效；验证码是临时数据。

**对外接口（公开）**

- 登录页 `/login`：邮箱 6 位验证码。
- OAuth：`/authorize`、`/oauth/token`、`/oauth/register`、`/.well-known/oauth-authorization-server`。
- issuer：`https://auth.littlelittlecloud.com`。

**对内接口（仅 Service Binding）**

- 校验 token：返回 user\_id、client\_id、audience、scope、过期时间。
- 按 user\_id 查用户基本信息。
- 不绑定任何域名路由，从公网访问不到。

**安全要求**

- token 按资源区分 audience（RFC 8707 resource 参数）。签给 Jade Shop 的 token 在 `llm.` 上无效，反之亦然。
- 会话 cookie 只设在 `auth.littlelittlecloud.com`，不设成 `.littlelittlecloud.com`，避免所有子域名（包括开发中的站点）都能读到。
- 存储层按“token 存在哪里”抽象，第一版只有统一存储；迁移阶段再加入读取三个旧 `OAUTH_KV` 的能力。
- 校验逻辑按“先新后旧”的结构编写，为迁移预留旧 token 路径。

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
| OAuth access token | 支持 MCP 或 OAuth 的 agent 客户端 | `auth.`，audience 为 `llm.littlelittlecloud.com` | 网关通过 Service Binding 交给 `auth.` 校验，再查白名单 |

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
- 因此 billing 依赖统一用户 ID，必须排在 `auth.` 之后。

**计量事件**

各服务通过 Cloudflare Queue 发送单次事件，按天汇总在 billing 内部完成，不让各服务自己先汇总。事件字段：

- `idempotency_key`：服务生成，billing 据此去重。
- `service`、`meter`、`quantity`、`occurred_at`。
- `payer`：付费主体（用户或空间）。
- `actor_user_id`、`space_id`（可选）：用于展示“哪个空间花了多少”。

**价格表第一版**

沿用 Agent Space 现有的 11 种计量项，单价从代码搬到 billing 里集中管理，再加上 `llm.` 的 token 计量：

- 应用运行：`app_days`、`runs`、`run_ms`
- 状态存储：`state_writes`、`state_bytes`、`storage_byte_days`
- 图片：`image_transforms`
- Machine Space：`machine_calls`、`machine_do_messages`、`machine_do_seconds`、`desktop_seconds`
- LLM（新增）：输入 token、输出 token

**余额与账本**

- 每个付费主体用一个 Durable Object 管理余额的加减，保证强一致，不会并发重复扣费。
- 账本只追加，落到 D1：发放（grant）、扣费（usage）、充值（topup）、调整（adjustment）。余额可以随时从账本重算核对。
- 贵的操作（如 `llm.` 推理）先预扣再结算：开始前冻结预估额度，结束后按实际用量结算。
- 新用户自动发放 `starter` 额度 200 美分，沿用现有规则。

**对内接口（仅 Service Binding）**

- 查询余额和权益。
- 预扣和结算。
- 用量汇总（按付费主体、按空间、按天），供各产品的用量页面展示。

**支付**

只在 billing 上接入（例如 Stripe）。支付回调写入账本一条 `topup` 记录，各产品不接触支付。

## 仓库与代码组织

所有服务放进一个私有 monorepo：在现有的 `LittleLittleCloud/agent-space` 上改名为 `littlelittlecloud-platform` 并设为私有，保留全部 git 历史。Agent Space 改为闭源，不再支持自部署；auth、billing 和 llm 网关作为新目录加入这个仓库。

**目录结构**

```
apps/
  agent-space/        # 现有代码，继续一份代码部署 agentspace / feed / machine 三个 Worker
  llm-gateway/
services/
  auth/
  billing/
packages/
  contracts/          # token 校验客户端、计量事件 schema、用户表 schema
docs/
  auth-billing-design.md
```

**工具链**

- pnpm workspaces + Turborepo，`packages/contracts` 按 workspace 引用，不发布。
- 每个 Worker 保留自己的 `wrangler` 配置。
- CI 按目录过滤，只部署有改动的服务；各服务独立发版、独立回滚。改 billing 不触发三个 Agent Space Worker 重新部署。

**闭源带来的简化**

- Agent Space 不再需要“内置认证 / 外部 issuer”两种模式。迁移期间保留内置的 Better Auth，三个 Worker 都切到 `auth.` 之后删除。
- 点数逻辑同理，切到 billing 之后从 Agent Space 中删除。
- 价格表和 `llm.` 白名单可以写在代码里；支付密钥等凭据仍然只放在 Cloudflare secrets。

**落地步骤**

1. 更新对外文案：agentspace 首页的“MIT 开源、可自部署”，以及 Baby Log 页面的“Built on Agent Space, which is open source”。
2. 仓库设为私有，并改名为 `littlelittlecloud-platform`。GitHub 会把旧地址重定向到新地址，现有克隆和 CI 不受影响；Cloudflare 的 Git 集成如果绑定了旧仓库名，要一起检查。
3. 现有代码移入 `apps/agent-space/`，建立 workspace 和按目录过滤的 CI，确认三个 Worker 仍能正常部署。
4. 新建 `packages/contracts` 和 `services/auth`，进入迁移计划第 1 阶段。

之前以 MIT 协议公开的代码，已获取者仍可按 MIT 使用；仓库没有 fork，实际影响为零。私有仓库的 GitHub Actions 有免费分钟数上限，按目录过滤部署后用量有限。

## 迁移计划

分五个阶段推进：先建 auth，让新服务接入；再建 billing；最后把三个应用逐个迁过去，顺序是 Machine Space、Baby Log、Agent Space。

**阶段与验收条件**

1. **上线 auth。** 建 Worker 和 D1，从 Agent Space 导入 16 个用户。验收：用导入的账号能登录，能完成一次完整的 OAuth 授权。
2. **新服务接入。** `llm.` 网关和 Jade Shop 使用 `auth.` 作为 issuer。验收：两者能各自拿到只对自己有效的 token；非白名单用户无法使用 `llm.`。
3. **上线 billing。** 先只接 Agent Space：它改为向 billing 发送用量事件、查询余额。验收：Agent Space 的余额判断全部来自 billing，按天汇总与旧表核对一致。
4. **接入支付。** 只接在 billing 上。
5. **三个应用迁移到 auth。** 按 Machine Space、Baby Log、Agent Space 的顺序，每个产品跑稳几天再进行下一个。Baby Log 和 Machine Space 的点数在这一步并入 billing。

**已连接的 MCP 客户端不掉线**

客户端存着三样东西：MCP 服务器地址、注册时记下的 token 端点和 client\_id、手里的 access token 和 refresh token。迁移期间这三样都保持有效：

- **旧端点保留。** `feed.../oauth/token` 等旧地址继续可用，内部转发给 `auth.`。
- **双重校验。** 各产品的 `/mcp` 先按新 issuer 校验，失败再去旧 `OAUTH_KV` 里查。
- **刷新时换发。** 客户端用旧 refresh token 刷新时，旧端点签发 `auth.` 的新 token。客户端陆续刷新后，就无感地迁到了新体系。
- **新连接走新 issuer。** 各产品 `/.well-known/oauth-protected-resource` 的 `authorization_servers` 改为 `https://auth.littlelittlecloud.com`。
- **观察旧 KV 清空。** 三个 KV 里 `token:` 的数量降到 0，或超过 refresh token 最长有效期后，下线旧端点。

注意事项：

- `client_id` 原样保留，`agent_connection` 表按它记录连接。客户端重新授权后会拿到新的 client\_id，迁移逻辑要识别并把旧记录标记为已替换，避免界面上出现重复连接。
- 那 1 个 ID 冲突的用户，旧 ID 保留为别名，因为 token 字符串和 grant 的 key 里都带着 user ID。
- refresh token 轮换后，上一个 refresh token 还能再用一次。切换当天不清理、不重写旧 grant。
- 网页会话不做兼容，用户用邮箱验证码重新登录一次。

**用户数据同步（第 5 阶段当天）**

- 按 `id` upsert，补进首次导入后新注册的 Agent Space 用户。
- 补上 Baby Log 和 Machine Space 各自独有的 1 个用户。
- 遇到 `email` 唯一索引冲突，进入人工确认，不自动覆盖。

**计费数据迁移**

- 不迁移历史用量，从迁移日开始重新计量。拆分前的历史在三个库里被复制过（12/13 到 12/16），直接相加会重复计算。
- 不迁移点数余额，给每个统一后的用户重新发放一笔 `starter` 额度。
- 迁移日从 R2 和应用状态重新扫描当前存储量，作为 `storage_byte_days` 和 `state_bytes` 的起点。
- 应用代码里的余额判断切到 billing 之前，必须先在 billing 里发好额度，否则用户会被判定余额为零。
- 旧计费表保留只读一个月左右，再清理。

**灰度与回滚**

- “刷新时签发新 token”做成按产品打开的开关，先开 Machine Space（1 个客户端注册、3 个连接）。
- 回滚只关开关，不退代码。产品端始终保留读取新 token 的能力，已经拿到新 token 的客户端不受影响。
- billing 的切换同样按产品进行，切换前后核对一周的按天汇总。

## 风险与待决问题

最大的风险是迁移时已连接的 agent 掉线；用户规模小（去重后 18 人），数据合并本身风险低。

**风险**

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 切换时 MCP 客户端掉线 | 27 个生效中的 agent 连接需要重新授权 | 旧端点保留 + 双重校验 + 刷新时换发；按产品开关灰度 |
| 1 个用户在 Agent Space 和 Baby Log 中 ID 不同 | 他的旧 token、成员关系和 agent 连接对不上 | 旧 ID 保留为别名，映射到统一用户 |
| 拆分前用量历史被复制 | 直接合并会重复计算 12/13–12/16 的用量 | 不迁移历史，从迁移日重新计量 |
| 余额判断切换早于额度发放 | 用户被判定余额为零、应用停止 | 先在 billing 发额度，再切换应用代码 |
| 三个应用共用 R2 桶 `agent-space-blobs` | 任一 Worker 在权限上都能读写其他产品的文件 | 本期不改；记录为后续事项 |
| 回滚后持有新 token 的客户端失效 | 已刷新的客户端掉线 | 回滚只关签发开关，产品端始终保留读新 token 的能力 |

**待决问题**

- [ ] Jade Shop 是否需要用户登录？如果只是游客下单，第 2 阶段只接 `llm.`。
- [ ] rest 是否会加登录？目前计划不接入。
- [ ] 支付服务商选哪家（例如 Stripe），以及第一批收费的产品和计量项。
- [ ] refresh token 的最长有效期，它决定旧端点最早何时可以下线。
- [ ] 是否提前通知 Agent Space 系列的用户迁移时间，以及用量页面会从零开始。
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
