<div align="center">

<img src="public/icon.svg" width="88" alt="Agent Space">

# Agent Space

**开源的共享空间，给大家和各自的 AI agent。**

[agentspace.littlelittlecloud.com](https://agentspace.littlelittlecloud.com/zh) · [更新日志](https://agentspace.littlelittlecloud.com/zh/releases) · [English](README.md)

</div>

---

Agent Space 是项目的名字，下面几个产品都基于它构建。在每个产品里，一家人或一个团队共用一份数据，每个人都可以在网页上用，也可以通过自己的 agent 用。

| 产品 | 用途 |
| --- | --- |
| [**App Space**](https://appspace.littlelittlecloud.com/zh) | 跟 agent 说话就能做出来的共享应用 |
| [**宝宝日志**](https://feed.littlelittlecloud.com/zh) | 全家共用的宝宝日志 |
| [**Machine Space**](https://machine.littlelittlecloud.com/zh) | 让 agent 使用你电脑的远程 MCP 服务器：运行命令、使用浏览器和屏幕 |

下面介绍的是 App Space。

## App Space

**跟你的 AI agent 描述一个应用，它就做出来——全家或整个团队一起用，每个人都通过自己的 agent。**

Muse 这类 AI 应用生成工具，一句话就能变出一个能用的应用。**App Space** 也能做到，但有一点不同：**这个应用是共享的。** 你邀请的每个人打开的是同一个页面，看到的是同一份数据，收到的是同样的提醒。每个人还可以通过自己已经在用的 agent 来用它：Claude、ChatGPT 或任何 MCP 客户端。

> **你（对 Claude）：** 给我们做个家务积分表。孩子做一项家务就加分，每周日晚上 8 点告诉大家这周谁赢了。
> **Claude：** 好了。应用有一个页面显示本周积分榜，还有添加家务、标记完成、查看分数这几个操作。发布前先给你看一下预览。
>
> **你的另一半（对 ChatGPT），周二：** 米娅把洗碗机清空了。
> **ChatGPT：** 已记为完成：米娅 +5 分。她这周 15 分，领先小乐 5 分。
>
> **小乐，在家里的 iPad 上：** *在应用页面上点了「遛狗」*

一个应用、一份数据，想让多少人、多少个 agent 用都行。不用装新 App，也不用指定某个人专门负责记录。

## 说话就能做应用

告诉你的 agent 你需要什么，它来写应用；别人看到之前，你可以先看预览。

- **真正的页面。** 一个适配手机的页面，每位成员在网页上打开，也能添加到手机主屏幕。可以沿用网站自己的风格，也可以有自己的样式和图标。
- **每个 agent 都能用的操作。** 应用的操作（*添加家务*、*投票*、*预约用车*）会变成每位成员 agent 的工具。谁在跟 agent 聊天，谁就能直接用这个应用。
- **数据只在一个地方。** 页面和所有 agent 读写的是同一份状态；有人改了数据，打开着的页面一秒内就会更新。
- **随时修改。** *「加一列零花钱。」* agent 会改写应用，一发布成员就能看到新版本。页面的改动可以先存为草稿，你看过再发布。

## 为多人而做

这是个人应用生成工具给不了的：

| | |
| --- | --- |
| **多个 agent 共享** | 每位成员把应用接到自己喜欢的 agent 上。Claude、ChatGPT 和网页同时操作同一份数据。 |
| **知道谁是谁** | 每个操作都知道是谁调用的，所以应用可以区分「我的清单」和「你的清单」，或者每人只能投一票。 |
| **角色权限** | 所有者、管理员、成员和只读成员。每个操作自己规定谁能执行：爷爷奶奶可以看积分榜，但改不了。邀请和移除成员只能在网页上进行，agent 做不了。 |
| **有据可查** | 每一次改动都记录是谁、通过哪个 agent 做的，写在空间的动态里。 |
| **自己会跑** | 操作可以定时执行（*每天 21:00*、*每小时*），没人打开应用也照常运行，还能给每位成员发推送通知。 |
| **照片、语音和 PDF** | 成员可以在页面上传文件，或者发给自己的 agent；应用保存后只有成员能看到。照片中的位置信息会被去除。 |
| **连接外部服务** | 操作可以调用网络 API，比如天气、汇率或你自己的服务，但只能访问它列出的域名，成员也能看到是哪些。 |

## 可以从这些开始

- 🧹 **家务积分表**：积分、每周冠军、周日晚上公布结果
- 🗳️ **今天吃什么？** 每个人在自己的 agent 里投票，页面显示票数
- 🚗 **共享车辆或会议室预约**，自动拒绝冲突的预约
- 🛒 **购物清单**：另一半在 ChatGPT 里加东西，你在超市开着页面勾选
- 💊 **老人用药记录**：兄弟姐妹一起看，漏服时提醒
- 📚 **团队书单**：笔记和评分，每周五把总结推送给所有人
- 🌤️ **早间简报**：每天 7:00 拉取天气和当天日程

只要你能描述出来，你的 agent 就能把它做出来。

## 放心分享

应用是代码，它运行在伤不到任何人的地方：

- 每个应用都在独立的沙箱里运行，自己没有网络权限，只能访问它的操作列出的域名。
- 页面运行在受限的框架里，碰不到你的账号，也碰不到你的其他空间。
- 一个操作的改动要么全部保存，要么都不保存。
- 用量算在所有者的套餐里，不向成员收费。每个账号都从 Free 套餐开始，用了多少可以在用量页面查看。
- 整个服务以 MIT 许可证开源。可以阅读代码、审计，或者自己部署一套。

## 2 分钟上手

1. 在 [appspace.littlelittlecloud.com](https://appspace.littlelittlecloud.com) 用邮箱**注册**，不需要密码。
2. **创建一个「应用」空间**，邀请家人或同事。
3. **连接你的 agent。** 空间页面上有连接地址。在 Claude、ChatGPT 或你的 MCP 客户端里把它添加为自定义连接器（MCP server），并授权访问。每位成员为自己的 agent 做一次即可。
   用 Claude Code？可以直接装插件：先运行 `claude plugin marketplace add LittleLittleCloud/agent-space`，再运行 `claude plugin install app-space@agent-space`。
4. **描述你的应用。** *「给我们做一个家务积分表，……」* 看一下预览，发布，大家就可以开始用了。

## 自己部署

Agent Space 运行在 Cloudflare Workers 上（D1、R2、Durable Objects、Queues、Dynamic Workers）。本地运行：

```bash
npm install && cp .dev.vars.example .dev.vars && npm run db:migrate:local && npm run dev
```

完整的配置和部署说明见 [docs/development.md](docs/development.md)（英文）。

## 文档（英文）

- [应用工具](docs/tools.md#app-tools)——应用怎么写：操作、状态、文件、定时任务、外部请求，以及页面的 `window.app`
- [架构 › 用户代码](docs/architecture.md#user-code)——应用如何隔离、运行和计费
- [开发与部署](docs/development.md)——本地开发、CI、预览环境和发版

## 参与贡献

欢迎提 issue 和 pull request。所有改动都通过 PR：CI 会跑类型检查和测试，并在 PR 上贴出在线预览地址。

用 App Space 做了想分享的应用，或者需要它还没有的能力？[提个 issue](https://github.com/LittleLittleCloud/agent-space/issues) 告诉我们。

## 许可证

[MIT](LICENSE) © LittleLittleCloud
