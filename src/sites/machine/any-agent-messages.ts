import type { Locale } from "../../i18n";

/** Strings of /add-computer-use-to-any-agent. */
const en = {
  title: "Add computer use to any agent that supports MCP",
  link: "How to add computer use and browser use to any agent →",
  lead: "Your agent can call MCP tools but has no computer use or browser use of its own? Connect it to Machine Space, a remote MCP server, and it gets a screen, a browser and a shell on a computer you own.",
  getTitle: "What the agent gets",
  tools: [
    ["computer", "screenshots, mouse and keyboard. The model needs to understand images."],
    ["browser", "opens pages, clicks and fills in fields. A snapshot returns the page as text, so models without vision can use it too."],
    ["exec", "runs shell commands. Long ones keep going in the background."],
  ] as [string, string][],
  setup: "Setup",
  pair: { title: "Pair a computer", body: "Run this on the computer, sign in here, add a computer to a machine space and enter the code. The default container mode needs Docker." },
  connect: { title: "Connect your agent", body: "Add a remote MCP server (Streamable HTTP) with this address, then sign in with OAuth when the client asks:", claudeCode: "In Claude Code:" },
  askTitle: "Example prompt",
  ask: "Open example.com in the browser on studio-mac, take a screenshot and tell me what is on the page.",
  whereTitle: "Whose screen is it?",
  where: [
    "Container mode (the default): a separate Linux desktop with its own Chrome, inside a container. The agent doesn't see your screen or your logins.",
    "Host mode: the computer's real screen and your own browser, where you may be signed in. Shell, screen and browser each stay off until you turn them on at that computer. Best for a VM or a spare computer.",
  ],
  knowTitle: "Notes",
  know: [
    "The client must support remote MCP servers with OAuth sign-in.",
    "Only owners and admins of the space can use the screen and the browser; members can run commands.",
    "No port is opened on the computer. It must be on and awake.",
    "Web pages can contain text that tries to steer an agent. Watch what it does before you let it send, buy or delete anything.",
  ],
  updated: "Last updated: December 30, 2026",
};

const zh: typeof en = {
  title: "给任何支持 MCP 的 agent 加上 computer use",
  link: "如何给任何 agent 加上 computer use 和 browser use →",
  lead: "你的 agent 能调用 MCP 工具，但自己没有 computer use 或 browser use？把它连到远程 MCP 服务器 Machine Space，它就能在你自己的电脑上使用屏幕、浏览器和 shell。",
  getTitle: "agent 能用什么",
  tools: [
    ["computer", "截图、鼠标和键盘。模型需要能看懂图片。"],
    ["browser", "打开网页、点击、填写内容。snapshot 以文字返回页面，不支持图片的模型也能用。"],
    ["exec", "运行 shell 命令，耗时长的会在后台继续。"],
  ],
  setup: "设置",
  pair: { title: "配对电脑", body: "在电脑上运行下面的命令，在这里登录，给 machine space 添加电脑，填入配对码。默认的容器模式需要 Docker。" },
  connect: { title: "连接 agent", body: "用下面的地址添加远程 MCP 服务器（Streamable HTTP），客户端提示时用 OAuth 登录：", claudeCode: "Claude Code 用这条命令：" },
  askTitle: "示例指令",
  ask: "在 studio-mac 的浏览器里打开 example.com，截图，告诉我页面上有什么。",
  whereTitle: "用的是谁的屏幕？",
  where: [
    "容器模式（默认）：容器里一个独立的 Linux 桌面，有自己的 Chrome。agent 看不到你的屏幕和登录状态。",
    "host mode：电脑的真实屏幕和你自己的浏览器，里面可能有你的登录状态。shell、屏幕和浏览器默认关闭，要在那台电脑上逐项打开。适合虚拟机或闲置电脑。",
  ],
  knowTitle: "注意",
  know: [
    "客户端要支持远程 MCP 服务器和 OAuth 登录。",
    "只有空间的所有者和管理员能使用屏幕和浏览器；成员可以运行命令。",
    "电脑上不开放端口。电脑要开着，不能睡眠。",
    "网页里可能有试图操纵 agent 的文字。让它发送、购买或删除之前，先看清它在做什么。",
  ],
  updated: "更新日期：2026 年 12 月 30 日",
};

export const anyAgentMessages: Record<Locale, typeof en> = { en, "zh-CN": zh };
