import type { Localized } from "../../i18n";
import { FREE_MACHINE_LIMITS, PRO_LIMITS } from "../../platform/plans";

const { machines, calls } = FREE_MACHINE_LIMITS;

export type Comparison = {
  title: string;
  description: string;
  /** The two columns' names; each row: what, first, second. */
  columns: [string, string];
  rows: [string, string, string][];
  /** When to choose which. */
  choose: { title: string; items: string[] }[];
  sources: { label: string; url: string }[];
};

export const compareCommon = {
  en: { sources: "Sources", more: "Built-in remote features, Tailscale and remote MCP compared", checked: "We make Machine Space. What this page says about others comes from their own pages, checked on December 30, 2026; tell us if something has changed.", moreUrl: "https://littlelittlecloud.com/blog/en/ai-agent-remote-computer", updated: "Last updated: December 30, 2026" },
  "zh-CN": { sources: "资料来源", more: "自带远程功能、Tailscale 和远程 MCP 三种方案的对比", checked: "Machine Space 是我们做的。本页关于其他产品的内容来自它们自己的页面，核对日期为 2026 年 12 月 30 日；如有变化，欢迎告诉我们。", moreUrl: "https://littlelittlecloud.com/blog/zh/ai-agent-remote-computer", updated: "更新日期：2026 年 12 月 30 日" },
};

export const COMPARISONS = ["desktop-commander", "mcp-desk", "local-vs-remote-mcp"] as const;
export type ComparisonId = (typeof COMPARISONS)[number];

const dcSources = [
  { label: "Desktop Commander: README", url: "https://github.com/wonderwhy-er/DesktopCommanderMCP" },
  { label: "Desktop Commander Remote MCP", url: "https://github.com/wonderwhy-er/DesktopCommanderMCP/blob/main/src/remote-device/README.md" },
  { label: "Desktop Commander: pricing", url: "https://desktopcommander.app/pricing/" },
];
const deskSources = [
  { label: "MCP Desk: docs", url: "https://mcpdesk.ai/docs" },
  { label: "MCP Desk: security", url: "https://mcpdesk.ai/security" },
  { label: "MCP Desk: pricing", url: "https://mcpdesk.ai/pricing" },
];

/** /compare/<id>. Facts about other products come from `sources`; change them only after checking there. */
export const comparisons: Record<ComparisonId, Localized<Comparison>> = {
  "desktop-commander": {
    en: {
      title: "Machine Space and Desktop Commander compared",
      description: "Both let Claude, ChatGPT and other MCP clients work on your computer from anywhere. Desktop Commander focuses on files and the terminal; Machine Space adds a screen, a browser, isolation and roles.",
      columns: ["Machine Space", "Desktop Commander Remote"],
      rows: [
        ["Shell commands", "Yes", "Yes"],
        ["File tools", "Through shell commands", "Dedicated tools to read, search and edit files, Excel and PDF included"],
        ["Screen, mouse and keyboard", "Yes", "Not among its tools"],
        ["Browser", "Yes", "Not among its tools"],
        ["Where commands run", "In a container by default; on the computer itself in host mode", "On the computer, as your user; its local server can also be installed in Docker"],
        ["Several people", "Spaces with roles and a shared activity log", "Your own devices, on your account"],
        ["Needs", "Docker for container mode", "Node.js"],
        ["Without a hosted service", "No", "Yes: the local MCP server is free, with no account"],
        ["Free plan", `${machines} computers, ${calls.toLocaleString("en")} commands a month`, "10,000 tool calls a month"],
        ["Paid plan", `Up to ${PRO_LIMITS.machines} computers, no monthly command limit, remote desktop`, "Unlimited tool calls, $20 a month plus VAT"],
      ],
      choose: [
        { title: "Choose Desktop Commander if", items: ["the work is editing files and running commands,", "the agent runs on the same computer, or", "you need more calls than our Free plan has."] },
        { title: "Choose Machine Space if", items: ["the agent needs a browser or a screen,", "it should work in a container and not see the rest of your computer, or", "several people's agents share the computer."] },
      ],
      sources: dcSources,
    },
    "zh-CN": {
      title: "Machine Space 和 Desktop Commander 对比",
      description: "两者都能让 Claude、ChatGPT 和其他 MCP 客户端远程使用你的电脑。Desktop Commander 专注文件和终端；Machine Space 还有屏幕、浏览器、隔离和角色权限。",
      columns: ["Machine Space", "Desktop Commander Remote"],
      rows: [
        ["Shell 命令", "有", "有"],
        ["文件工具", "通过 shell 命令", "有专门的读取、搜索和编辑工具，支持 Excel 和 PDF"],
        ["屏幕、鼠标和键盘", "有", "工具列表里没有"],
        ["浏览器", "有", "工具列表里没有"],
        ["命令在哪里运行", "默认在容器里；host mode 下直接在电脑上", "以你的用户身份直接在电脑上运行；本地服务器也可以装在 Docker 里"],
        ["多人使用", "空间有角色和共同的活动记录", "你自己账号下的设备"],
        ["需要", "容器模式需要 Docker", "Node.js"],
        ["不经过托管服务", "不支持", "支持：本地 MCP 服务器免费，不用账号"],
        ["免费套餐", `${machines} 台电脑，每月 ${calls} 条命令`, "每月 10,000 次工具调用"],
        ["付费套餐", `最多 ${PRO_LIMITS.machines} 台电脑，命令不限次数，含远程桌面`, "工具调用不限次数，每月 $20，另加增值税"],
      ],
      choose: [
        { title: "适合用 Desktop Commander", items: ["主要是改文件和跑命令；", "agent 就在同一台电脑上；", "我们的 Free 套餐次数不够用。"] },
        { title: "适合用 Machine Space", items: ["agent 需要浏览器或屏幕；", "希望它在容器里工作，看不到电脑上的其他内容；", "几个人的 agent 共用一台电脑。"] },
      ],
      sources: dcSources,
    },
  },
  "mcp-desk": {
    en: {
      title: "Machine Space and MCP Desk compared",
      description: "Both connect your computers to AI agents over remote MCP, without open ports, with commands, a screen and a live view. They differ in isolation, encryption and how people share a computer.",
      columns: ["Machine Space", "MCP Desk"],
      rows: [
        ["Shell commands", "Yes", "Yes"],
        ["Screen, mouse and keyboard", "Yes", "Yes, after approval at the computer"],
        ["Browser", "Chrome in the container; in host mode your own browser", "Your own Chrome, with its extension"],
        ["Where the agent works", "In a container with its own desktop by default; on the computer itself in host mode", "On the computer, with the permissions of the MCP Desk agent"],
        ["Limits you can set", "Container or host mode, shared folders, network, GPU; in host mode shell, screen and browser", "Full, playbooks or read-only mode; tool allow and deny lists; folders for file tools"],
        ["End-to-end encryption", "No: traffic is encrypted to our server, which passes it on", "Yes, with its bridge for local clients; not for ChatGPT or Claude on the web"],
        ["Watching live", "Remote desktop of the container, on Pro", "Live view of the computer's screen"],
        ["Several people", "Spaces with roles, on every plan", "Shared desks and members on its plan for organizations"],
        ["Platforms", "macOS, Linux, Windows", "macOS, Linux, Windows; Android as an experiment"],
        ["Free plan", `${machines} computers, ${calls.toLocaleString("en")} commands a month`, "For individuals: 10 computers through its bridge or 5 through its gateway"],
      ],
      choose: [
        { title: "Choose MCP Desk if", items: ["you use a local client and want end-to-end encryption,", "you want to watch your computer's real screen for free, or", "you want to connect an Android device."] },
        { title: "Choose Machine Space if", items: ["the agent should work in a container, away from your files, screen and logins,", "you share computers with family or a team and want roles and one activity log."] },
      ],
      sources: deskSources,
    },
    "zh-CN": {
      title: "Machine Space 和 MCP Desk 对比",
      description: "两者都通过远程 MCP 把你的电脑连到 AI agent，不用开放端口，都能运行命令、使用屏幕和实时观看。区别在隔离、加密和多人共用的方式。",
      columns: ["Machine Space", "MCP Desk"],
      rows: [
        ["Shell 命令", "有", "有"],
        ["屏幕、鼠标和键盘", "有", "有，要先在电脑上批准"],
        ["浏览器", "容器里的 Chrome；host mode 下是你自己的浏览器", "你自己的 Chrome，通过它的扩展"],
        ["agent 在哪里工作", "默认在有独立桌面的容器里；host mode 下直接在电脑上", "直接在电脑上，权限和 MCP Desk 的 agent 程序相同"],
        ["可以设置的限制", "容器或 host mode、共享文件夹、网络、GPU；host mode 下的 shell、屏幕和浏览器", "full、playbooks 或 read-only 模式；工具允许和禁止列表；文件工具可用的文件夹"],
        ["端到端加密", "没有：到我们服务器的流量是加密的，由服务器转发", "有，本地客户端通过它的 bridge 使用；ChatGPT 和网页版 Claude 不支持"],
        ["实时观看", "容器的远程桌面，需要 Pro", "电脑屏幕的实时画面"],
        ["多人使用", "所有套餐都有带角色的空间", "组织套餐有成员和共享电脑"],
        ["平台", "macOS、Linux、Windows", "macOS、Linux、Windows；Android 为实验性支持"],
        ["免费套餐", `${machines} 台电脑，每月 ${calls} 条命令`, "个人免费：通过 bridge 最多 10 台，通过 gateway 最多 5 台"],
      ],
      choose: [
        { title: "适合用 MCP Desk", items: ["用本地客户端，并且需要端到端加密；", "想免费观看电脑的真实屏幕；", "想连接 Android 设备。"] },
        { title: "适合用 Machine Space", items: ["希望 agent 在容器里工作，接触不到你的文件、屏幕和登录状态；", "和家人或团队共用电脑，需要角色和统一的活动记录。"] },
      ],
      sources: deskSources,
    },
  },
  "local-vs-remote-mcp": {
    en: {
      title: "Local and remote MCP servers: which one to use for your computer",
      description: "A local MCP server runs next to the agent; a remote one is reached over the internet. For letting an agent use a computer, the question is whether the agent and the computer are in the same place.",
      columns: ["Local MCP server", "Remote MCP server"],
      rows: [
        ["Where it runs", "On the computer the client runs on, started by it (stdio)", "Anywhere, at an https address (Streamable HTTP)"],
        ["Claude and ChatGPT on the web or a phone", "Can't reach it", "Can use it"],
        ["Desktop and command-line clients", "Yes", "Yes, if they support remote servers"],
        ["Setup", "A command in each client's configuration, on each computer", "One address, then sign in"],
        ["Signing in", "None; it has your user's rights", "Usually OAuth, which can be revoked"],
        ["Where data goes", "From the server to the client on the same computer, then to the model", "Also through the remote server"],
        ["Works offline", "The server does; a cloud model doesn't", "No"],
        ["Several people or agents", "One copy for each", "All use the same server"],
      ],
      choose: [
        { title: "Choose a local server if", items: ["the agent runs on the computer it should use, and", "only you use it, or data must not pass through another service."] },
        { title: "Choose a remote server if", items: ["you ask from the web, a phone or another computer,", "several agents or people use the same computer, or", "you want to connect a client without installing something next to it."] },
        { title: "Where Machine Space fits", items: ["It is a remote MCP server for a computer that stays yours: commands still run there. A small program on the computer connects out to Machine Space, so no port is opened."] },
      ],
      sources: [
        { label: "Model Context Protocol: transports", url: "https://modelcontextprotocol.io/specification/2025-06-18/basic/transports" },
        { label: "Claude: custom connectors", url: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
        { label: "ChatGPT: custom MCP servers", url: "https://developers.openai.com/api/docs/guides/custom-mcp-server" },
      ],
    },
    "zh-CN": {
      title: "本地和远程 MCP 服务器：让 agent 用电脑该选哪种",
      description: "本地 MCP 服务器和 agent 在同一台电脑上，远程的通过互联网访问。要让 agent 使用一台电脑，关键看 agent 和电脑是不是在同一个地方。",
      columns: ["本地 MCP 服务器", "远程 MCP 服务器"],
      rows: [
        ["在哪里运行", "在客户端所在的电脑上，由客户端启动（stdio）", "任何地方，通过 https 地址访问（Streamable HTTP）"],
        ["网页和手机上的 Claude、ChatGPT", "访问不到", "可以用"],
        ["桌面和命令行客户端", "可以用", "支持远程服务器的可以用"],
        ["设置", "每台电脑、每个客户端都要配置启动命令", "填一个地址，然后登录"],
        ["登录", "不需要，拥有你的用户权限", "通常用 OAuth，可以撤销"],
        ["数据经过哪里", "在同一台电脑上从服务器到客户端，再到模型", "还会经过远程服务器"],
        ["离线能用吗", "服务器可以，云端模型不行", "不能"],
        ["多个人或多个 agent", "各装一份", "共用一个服务器"],
      ],
      choose: [
        { title: "适合用本地服务器", items: ["agent 就在它要使用的那台电脑上，并且", "只有你自己用，或者数据不能经过其他服务。"] },
        { title: "适合用远程服务器", items: ["你从网页、手机或另一台电脑下指令；", "多个 agent 或几个人使用同一台电脑；", "想连接客户端，但不想在它旁边装东西。"] },
        { title: "Machine Space 属于哪种", items: ["它是远程 MCP 服务器，但电脑还是你自己的，命令仍在那台电脑上运行。电脑上的小程序主动连接 Machine Space，不用开放端口。"] },
      ],
      sources: [
        { label: "Model Context Protocol：传输方式（英文）", url: "https://modelcontextprotocol.io/specification/2025-06-18/basic/transports" },
        { label: "Claude：自定义连接器（英文）", url: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
        { label: "ChatGPT：自定义 MCP 服务器（英文）", url: "https://developers.openai.com/api/docs/guides/custom-mcp-server" },
      ],
    },
  },
};
