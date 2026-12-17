import type { Locale } from "../../i18n";

/** Strings of the machine site's own shell and home page. Everything else comes from the shared catalogs. */
const en = {
  title: "Lend your computer to your agents",
  heading: "Lend your computer to your agents.",
  lead: "Pair a computer with one command. Your agents run commands on it, and with your say-so use its browser and screen. Share it with the people you trust; every command is on the record.",
  cta: "Sign in",
  copy: "Copy",
  install: "Install msc on the computer",
  unix: "macOS / Linux (Terminal)",
  windows: "Windows (PowerShell)",
  installHint: "It shows a pairing code. Sign in here, add a computer and enter the code.",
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
};

const zh: typeof en = {
  title: "把电脑借给你的 agent",
  heading: "把你的电脑借给 agent 用。",
  lead: "一条命令配对一台电脑。你的 agent 在上面执行命令；你同意的话，还能用它的浏览器和屏幕。可以共享给你信任的人，每条命令都有记录。",
  cta: "登录",
  copy: "复制",
  install: "在那台电脑上安装 msc",
  unix: "macOS / Linux（终端）",
  windows: "Windows（PowerShell）",
  installHint: "它会显示一个配对码。在这里登录、添加电脑，填入配对码即可。",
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
};

export const machineSiteMessages: Record<Locale, typeof en> = { en, "zh-CN": zh };
