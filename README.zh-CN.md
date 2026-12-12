<div align="center">

<img src="public/icon.svg" width="88" alt="Agent Space">

# Agent Space

**和家人、同事共用的空间——每个人都通过自己已经在用的 AI agent 来使用。**

[**立即使用 → agentspace.littlelittlecloud.com**](https://agentspace.littlelittlecloud.com) · [更新日志](https://agentspace.littlelittlecloud.com/releases) · [English](README.md)

</div>

---

大多数 AI agent 都是私人的：你告诉自己 agent 的事，别人的 agent 并不知道。Agent Space 给一个家庭或团队**一个共享的地方**，每位成员的 agent 都读写同一份数据。

创建一个空间，邀请家人或同事，每个人把它连接到自己常用的 agent——Claude、ChatGPT 或任何 MCP 客户端。之后只要说话就行：

> **你（对 Claude）：** 刚给宝宝喂了 120 ml 奶粉。
> **你的另一半（对 ChatGPT），一小时后：** 宝宝上次什么时候吃的？
> **ChatGPT：** 14:05 喝了 120 ml 奶粉，是你另一半记的，距现在 1 小时 10 分钟。

不用学新 App，也不用指定某个人专门记账记数。每个人用自己顺手的工具，数据都在同一个地方。

## 能用来做什么

### 🍼 宝宝记录——给新手爸妈和带娃的人
谁喂了奶、换了尿布、哄睡了，就告诉自己的 agent，全家立刻都能看到。

- 喂奶、尿布、睡眠、体重、身高、黄疸、洗澡、户外时间
- *“她今天吃了多少？”*——每日汇总和趋势，距上次喂奶多久
- 按月龄的**成长指南**：里程碑、亲子活动、需要就医的警示信号，每条都注明来源（国家卫健委、WHO、CDC、AAP）；早产宝宝按矫正月龄
- 每日待办和贴心提醒，也可以加家里自己的待办
- 共享的**家庭相册**：把照片发给 agent，标记第一次笑
- 一次性导入其他 App 里的历史记录

<p align="center">
<img src="docs/images/zh-baby-home.jpg" width="240" alt="宝宝记录首页：距上次喂奶、睡眠和尿布状态、一键记录">&nbsp;&nbsp;<img src="docs/images/zh-baby-trends.jpg" width="240" alt="出生以来的体重趋势">&nbsp;&nbsp;<img src="docs/images/zh-baby-growth.jpg" width="240" alt="成长指南待办，注明来源">
</p>

### 💰 家庭账本——给一起管钱的家庭
把小票拍给 agent，它会识别商家、日期、金额和明细，按分类拆成一笔支出、附上照片，并复述给你确认。

- 底层是真正的复式记账：现金、银行卡、微信、支付宝、信用卡——余额和净资产永远对得上
- 多币种、按分类的月度预算、周期账单提醒
- 报表：分类支出、12 个月趋势、净资产变化
- 导入微信、支付宝和银行账单，自动识别重复
- 随时导出 CSV 或 Beancount——数据永远是你的

<p align="center">
<img src="docs/images/zh-ledger-home.jpg" width="240" alt="账本首页：本月支出、预算和支出前几类">&nbsp;&nbsp;<img src="docs/images/zh-ledger-reports.jpg" width="240" alt="报表：分类支出，导出 CSV 和 Beancount">
</p>

### 🖥️ 共享电脑——给团队和进阶用户
配对一次电脑，成员的 agent 就能在上面执行命令——像 SSH，但用的是你已经在用的 agent。

- 一行命令完成配对，无需开端口：主动向外连接，家里和公司的路由器后面都能用
- 每条命令都在加固的 Linux 容器里运行，只能看到一个文件夹，不碰宿主机
- 长任务在后台继续跑，结束时通知所有人
- 可选 GPU 直通，适合机器学习；每条命令都记录是谁、用哪个 agent 执行的

## 为什么选 Agent Space

| | |
| --- | --- |
| **用你自己的 agent** | 支持 Claude、ChatGPT 以及任何支持 [MCP](https://modelcontextprotocol.io) 的客户端，每个人用自己喜欢的。 |
| **唯一的数据来源** | 所有 agent 和网页读写同一份记录，实时同步。 |
| **有据可查** | 每次改动都记录是谁、通过哪个 agent 做的。记错了，一句“撤销”就行。 |
| **角色和权限** | owner、admin、member、viewer——爷爷奶奶可以只看不改；邀请和移除成员只能在网页上操作，agent 做不到。 |
| **不打扰的通知** | 推送到手机，自己的操作不通知自己，可按空间静音、设置免打扰时段。 |
| **任何设备都能用** | 移动优先的网页应用，可添加到主屏幕，想点不想说的时候也方便。 |
| **中英双语** | 应用和每个空间都完整支持简体中文和 English。 |
| **重视隐私** | 照片会去除位置信息；文件只有空间成员能看到。 |
| **开源** | 整个服务都在这个仓库里，采用 MIT 许可证。可以读代码、审计，也可以自己部署。 |

## 2 分钟上手

1. 在 [agentspace.littlelittlecloud.com](https://agentspace.littlelittlecloud.com) 用邮箱**注册**——不需要密码。
2. **创建空间**——宝宝记录、家庭账本或共享电脑——邀请家人或同事。
3. **连接 agent。** 每个空间页面都显示它的连接地址。在 Claude、ChatGPT 或 MCP 客户端里把它添加为自定义连接器（MCP server），并授权访问。
4. **开始对话。** *“记一次尿布，湿的。”* *“这是晚饭的小票。”* *“在共享电脑上跑一下测试。”*

更喜欢点屏幕？agent 能做的事，网页上都能做。

## 自己部署

Agent Space 运行在 Cloudflare Workers 上（D1、R2、Durable Objects、Queues）。本地运行：

```bash
npm install && cp .dev.vars.example .dev.vars && npm run db:migrate:local && npm run dev
```

完整的配置和部署说明见 [docs/development.md](docs/development.md)（英文）。

## 文档（英文）

- [Agent 工具](docs/tools.md)——按空间类型列出所有工具及所需角色
- [架构](docs/architecture.md)——平台层、空间类型契约、网页应用和多语言
- [开发与部署](docs/development.md)——本地开发、CI、预览环境和发版

## 参与贡献

欢迎提 issue 和 pull request。所有改动都通过 PR：CI 会跑类型检查和测试，并在 PR 上贴出在线预览地址。新增一种空间类型只需在 `src/spaces/` 下加一个文件夹，再在 registry 里加一行——见[架构](docs/architecture.md)。

**你的企业、诊所、学校或社区想要专属的空间类型？** [提个 issue](https://github.com/LittleLittleCloud/agent-space/issues) 告诉我们。

## 许可证

[MIT](LICENSE) © LittleLittleCloud
