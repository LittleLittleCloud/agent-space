# Handoff：新建 littlelittlecloud-platform，抽离 auth / billing

> 交给 Claude Code 继续执行。完整设计见 `docs/auth-billing-design.md`
> （在线版：https://claude.ai/artifact/RqXroxkDDRBgWcnTvYHB2e ，含架构图；Markdown 导出里架构图是占位符）。两者不一致时以仓库里的 Markdown 为准，在线版已不再维护。
> 状态截至 2026-12-24。

## 目标

1. 新建私有 monorepo `LittleLittleCloud/littlelittlecloud-platform`，放 auth、billing、llm 网关和 contracts。
2. `agent-space` 保持公开、不改名、不改造；它公开只是为了免费 CI，不支持他人部署。
3. 新建内部服务 `auth.littlelittlecloud.com`（认证）和 `billing`（计费）。
4. 新服务（`llm.` 网关、Jade Shop）先接入；之后把 Agent Space 系列（machine → feed → agentspace）迁过去。
5. 迁移对用户的影响限于：每个 MCP 连接重新授权一次，网页重新登录一次；空间和业务数据不变。

## 已定决策（不要重新讨论）

- **仓库**：新服务都在 `littlelittlecloud-platform`（私有）。`agent-space` 维持现状：公开、不改名、不转私有、不移动目录，现有部署流程（`deploy.yml`、`v*` tag）、msc 和 Claude 插件都不动。三个产品迁移完后再评估是否把 `agent-space` 连同历史并入 `littlelittlecloud-platform`。
- **目录**：`services/auth`、`services/billing`、`apps/llm-gateway`、`packages/contracts`、`docs/`。pnpm workspaces + Turborepo；每个 Worker 保留自己的 wrangler 配置；CI 按目录过滤部署，生产 tag 按服务加前缀（`auth-v*`、`billing-v*`、`llm-gateway-v*`）。
- **跨仓库接口**：`packages/contracts` 是唯一来源；`agent-space` 里放一份注明来源和版本号的副本。platform 侧接口保持向后兼容，先于产品发布。
- **Agent Space 认证方式**：迁移后直接依赖 `auth.` 和 billing，不保留"内置 / 外部"两种模式；内置 Better Auth 和点数逻辑在切换并稳定 30 天后删除。issuer 地址和 Service Binding 写在 wrangler 配置里，不硬编码。
- **公开仓库的边界**：Cloudflare 资源 ID、用户数据、价格和白名单、内部设计文档这类资料只放 `littlelittlecloud-platform`，不进 `agent-space`。本文件和设计文档目前暂存在 `agent-space` 的 PR #178 中，新仓库建好后移过去。
- **auth**：只管认证（你是谁），不管业务授权。schema 与 Agent Space 的四张 Better Auth 表完全一致（`user`、`account`、`session`、`verification`，snake_case，时间为 Unix 秒），不给 `user` 加字段。技术栈：Better Auth + `@cloudflare/workers-oauth-provider`。issuer = `https://auth.littlelittlecloud.com`。token 按资源区分 audience。会话 cookie 只设在 `auth.` 域名。对内接口用 `WorkerEntrypoint` 的 RPC 暴露，只走 Service Binding。各产品网页是 auth 的第一方 OAuth 客户端，自己保存会话。
- **授权页**：页面在 auth；可选空间由产品提供，`agent_connection` 由产品创建，auth 只原样保存 props。撤销由产品发起。
- **首批用户**：导入三个库按邮箱去重后的 18 人，保留原 `id` 和 `created_at`；ID 冲突的 1 人以 Agent Space 的为准；不导入 session / verification。auth 上线后，三个产品的新用户先向 auth 取 ID。产品库保留本地 `user` 表作为副本。
- **llm.**：白名单放在网关（按 `user_id`），不放 auth；API key 由网关签发和存储；OAuth token 由 auth 签发、网关校验。
- **billing**：在 auth 之后、接入支付之前建。各服务发单次计量事件（带幂等键，走 Queue），billing 内部按天汇总；每个付费主体一个 Durable Object 管余额，只追加账本落 D1；贵的操作先预扣再结算。存储量按天上报快照，`app_days` 由 billing 推出。`starter` 由 billing 首次遇到用户时发放。billing 不可用时，便宜的操作放行，贵的操作拒绝。支付只接在 billing。
- **计费数据不做后向兼容**：不迁历史用量（拆库前 12/13–12/16 的历史被复制过，不能相加），点数按规则重新发放 `starter` 200 美分；迁移日重新扫描当前存储量作为起点；先发额度再切余额判断。
- **已有 MCP 连接不兼容旧 token**：切换后每个连接重新授权一次。不做双重校验、刷新换发、旧端点转发，也不保留 `client_id`。按产品做开关，先切 Machine Space；回滚就是关开关。切换当天改写冲突用户的旧 ID，并把旧 `agent_connection` 整批标记为已撤销。切换前实测常用客户端并通知用户。
- **范围外**：Stock 500（保留 `stock500-auth`）、rest（无登录）。身份属性（角色/组）等迁移完成后再做。

## 执行顺序

0. **用户先在 GitHub 新建空的私有仓库 `LittleLittleCloud/littlelittlecloud-platform`。** 提交本文件和 `docs/auth-billing-design.md`。
1. 建 pnpm workspace、Turborepo 和按目录过滤的 CI（GitHub Actions 或 Cloudflare Workers Builds，见待决问题）。
2. 建 `packages/contracts`（token 校验客户端、计量事件 schema、用户表 schema）。
3. 建 `services/auth`：`0000_init.sql` = 从 Agent Space 迁移文件摘出的四张表 DDL；登录页（邮箱 6 位验证码）、授权页、OAuth 端点、对内接口；18 人的导入脚本；三个产品的新用户改为向 auth 取 ID。
4. `apps/llm-gateway` 与 Jade Shop 接入 auth。
5. 建 `services/billing`，先只接 Agent Space。
6. 接入支付（只在 billing）。
7. 按 machine → feed → agentspace 迁移到 auth 和 billing。每个产品接入时，在 `agent-space` 里加入 contracts 副本和对 `auth.`、billing 的调用，并更新首页和 README 里"开源、可自行部署"的说法。

## Cloudflare 资源（账号 `c1175ba92905ae7eb4bf4f0f987ca8d2`，名称 LittleLittleCloud）

| 用途 | 名称 | ID |
| --- | --- | --- |
| Worker | `agent-space` → agentspace.littlelittlecloud.com | |
| Worker | `agent-space-feed` → feed.littlelittlecloud.com | |
| Worker | `agent-space-machine` → machine.littlelittlecloud.com | |
| D1 | `agent-space` | `3fb01baf-2ead-4b65-84ba-356192c86605` |
| D1 | `agent-space-feed` | `f5f0556f-b458-4f30-946c-8f2d4d132c69` |
| D1 | `agent-space-machine` | `e4c98903-a0ec-4c4d-9db7-ccfe191a29c0` |
| KV `OAUTH_KV` | agentspace | `3a025be277844901ac0a95d561ddfcdb` |
| KV `OAUTH_KV` | feed | `38c031d6420e4c37b25ea87f374d84d9` |
| KV `OAUTH_KV` | machine | `5fcda71728544faa9510c7f9b92a3276` |
| R2 | `agent-space-blobs`（三者共用） | |
| Queue | `agent-space-notify` / `agent-space-feed-notify` / `agent-space-machine-notify` | |

三个 Worker 都是 v0.30.1，靠 `SPACE_TYPES`（`app` / `feeding` / `machine`）区分产品，每个都有自己的 `BETTER_AUTH_SECRET` 和 VAPID 密钥。文档初稿还列了 `CONSENT_SECRET`，但仓库代码没有用到它；如果 Cloudflare 上确有这个 secret，确认后再清理。

## 数据现状（只读查询，2026-12-24）

- 用户：agentspace 16 / feed 10 / machine 3；按邮箱去重共 18 人。重叠邮箱中只有 1 个用户在 agentspace 与 feed 的 ID 不同，其余 ID 一致。
- 生效中的 agent 连接 21 / 3 / 3；OAuth KV 客户端 17 / 2 / 1。
- 三个库的 `account` 表为空（全部邮箱验证码登录）。
- 点数全是 `starter` 免费额度，共 $58，无付费。

## 护栏

- 对生产 D1 / KV / Worker 的任何写操作、部署、删除，先向用户确认。
- 之前的调查全部是只读的，没有改动过任何 Cloudflare 资源。
- 已下线服务的残留资源（`commercekeep`、`seo-email-mvp`、`llm-bootstrap` Worker，`shop-mcp` D1）不在本次范围内，不要清理，除非用户要求。
