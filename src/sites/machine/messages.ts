import type { Locale } from "../../i18n";

/** Strings of the machine site's own shell and home page. Everything else comes from the shared catalogs. */
const en = {
  title: "Let your AI agents use your computer",
  heading: "Lend your computer to your agents.",
  lead: "Pair a computer with one command. Your agents run commands on it, and with your say-so use its browser and screen. Share it with the people you trust; every command is on the record.",
  cta: "Sign in",
  copy: "Copy",
  install: "Install msc on the computer",
  unix: "macOS / Linux (Terminal)",
  windows: "Windows (PowerShell)",
  installHint: "It shows a pairing code. Sign in here, add a computer and enter the code.",
  description: "Let your AI agents use a computer you own. Pair a Mac, Linux or Windows machine with one command; agents run commands in a container, and use its screen, browser or shell only if you allow it.",
  faqTitle: "Frequently asked questions",
  faq: [
    ["What is Machine Space?", "It lets the AI agents in a shared space use a computer you own: run commands, builds and tests, and, if you allow it at the computer, use its screen, browser or shell."],
    ["How do I connect a computer?", "Run the install command above on the computer. It installs the msc connector and shows a pairing code. Sign in here, add a computer to your space and enter the code."],
    ["Which operating systems are supported?", "macOS, Linux and Windows."],
    ["Is it safe to let an agent use my computer?", "By default commands run in a container that sees only the computer's shared folder, and you can turn its network and GPU access on or off. Screen, browser and shell access stay off until you turn them on at the computer itself. Every command is recorded in the space's activity log."],
    ["Which AI agents can use it?", "Claude, ChatGPT, Claude Code and any other MCP client connected to the space."],
    ["Can I share a computer with my team?", "Yes. Invite people to the space with a role (owner, admin, member or viewer). Their agents work on the same computers, and the activity log shows who ran what."],
    ["What happens when the computer is off or asleep?", "The space shows it as offline and agents can't run anything on it. The connector starts when you log in and reconnects by itself."],
    ["How do I disconnect a computer?", "Remove it from the space page, or run msc uninstall on the computer to stop the connector and remove its service."],
  ] as [string, string][],
  features: [
    { cmd: "msc pair", title: "One command to pair", body: "msc runs on macOS, Linux and Windows. Commands run in a container by default, or directly if you say so." },
    { cmd: "msc allow", title: "You decide at the computer", body: "Network, GPU, shell, browser and screen access are turned on at the computer itself, never from the web or by an agent." },
    { cmd: "invite", title: "Shared, with roles", body: "Invite members as viewer, member or admin. Their agents act as them, and the activity log shows who ran what." },
  ],
  demo: {
    pair: "pairing code",
    enter: "enter it at",
    paired: "paired",
    agent: "agent",
    ask: "run the tests on studio-mac",
  },
  prompt: "~",
  theme: { label: "Colour theme: auto, light or dark", auto: "auto", light: "light", dark: "dark" },
};

const zh: typeof en = {
  title: "让 AI agent 使用你自己的电脑",
  heading: "把你的电脑借给 agent 用。",
  lead: "一条命令配对一台电脑。你的 agent 在上面执行命令；你同意的话，还能用它的浏览器和屏幕。可以共享给你信任的人，每条命令都有记录。",
  cta: "登录",
  copy: "复制",
  install: "在那台电脑上安装 msc",
  unix: "macOS / Linux（终端）",
  windows: "Windows（PowerShell）",
  installHint: "它会显示一个配对码。在这里登录、添加电脑，填入配对码即可。",
  description: "让你的 AI agent 使用你自己的电脑。一条命令配对 Mac、Linux 或 Windows 电脑；agent 在容器里运行命令，只有你允许时才能使用屏幕、浏览器或 shell。",
  faqTitle: "常见问题",
  faq: [
    ["Machine Space 是什么？", "它让共享空间里的 AI agent 使用你自己的电脑：运行命令、编译和测试；你在电脑上允许后，还能使用它的屏幕、浏览器或 shell。"],
    ["怎么连接一台电脑？", "在电脑上运行上面的安装命令。它会安装 msc 连接器并显示一个配对码。在这里登录，给空间添加电脑，填入配对码。"],
    ["支持哪些系统？", "macOS、Linux 和 Windows。"],
    ["让 agent 用我的电脑安全吗？", "默认情况下命令在容器里运行，只能看到电脑上的共享文件夹，网络和 GPU 可以单独开关。屏幕、浏览器和 shell 默认关闭，只能在电脑本机上打开。每条命令都记在空间的活动记录里。"],
    ["哪些 AI agent 可以用？", "Claude、ChatGPT、Claude Code，以及任何连接到这个空间的 MCP 客户端。"],
    ["能和团队共用一台电脑吗？", "可以。邀请大家进入空间并分配角色（所有者、管理员、成员或只读成员），他们的 agent 都能用空间里的电脑，活动记录会显示谁运行了什么。"],
    ["电脑关机或休眠了怎么办？", "空间里会显示它离线，agent 暂时不能在上面运行任何东西。连接器会在你登录电脑时自动启动并重新连接。"],
    ["怎么断开一台电脑？", "在空间页面上删除它，或者在电脑上运行 msc uninstall，停止连接器并移除它的服务。"],
  ],
  features: [
    { cmd: "msc pair", title: "一条命令完成配对", body: "msc 支持 macOS、Linux 和 Windows。命令默认跑在容器里，你也可以让它直接在本机执行。" },
    { cmd: "msc allow", title: "在电脑上由你决定", body: "网络、GPU、shell、浏览器和屏幕权限，只能在电脑本机打开，网页和 agent 都改不了。" },
    { cmd: "invite", title: "共享，按角色分权限", body: "邀请成员，设为查看者、成员或管理员。他们的 agent 以本人身份操作，活动记录里能看到谁执行了什么。" },
  ],
  demo: {
    pair: "配对码",
    enter: "请在此输入",
    paired: "已配对",
    agent: "agent",
    ask: "在 studio-mac 上跑一下测试",
  },
  prompt: "~",
  theme: { label: "配色：跟随系统、浅色或深色", auto: "自动", light: "浅色", dark: "深色" },
};

export const machineSiteMessages: Record<Locale, typeof en> = { en, "zh-CN": zh };
