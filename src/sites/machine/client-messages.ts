import type { Localized } from "../../i18n";

/** In a step, `mcp` shows the MCP address and `command` a text to copy; {mcp} in it is the MCP address. */
export type ClientStep = { text: string; mcp?: boolean; command?: string };
export type ClientGuide = { title: string; description: string; steps: ClientStep[]; ask: string; know: string[]; docs: { label: string; url: string } };

/** Texts every client's page shares. */
export const clientCommon = {
  en: {
    setup: "Setup",
    pair: { title: "Pair the computer", body: "Run this on it, sign in here, add a computer to a machine space and enter the code. The default container mode needs Docker." },
    connect: "Connect",
    try: "Try it",
    knowTitle: "Good to know",
    shared: [
      "By default the agent works in a container with its own desktop and Chrome. It sees only the folders you share, not your screen or your logins.",
      "Only owners and admins of the space can use the screen and the browser; members can run commands.",
      "The computer must be on and awake.",
    ],
    updated: "Last updated: December 30, 2026",
  },
  "zh-CN": {
    setup: "设置",
    pair: { title: "配对电脑", body: "在那台电脑上运行下面的命令，在这里登录，给 machine space 添加电脑，填入配对码。默认的容器模式需要 Docker。" },
    connect: "连接",
    try: "试一下",
    knowTitle: "注意",
    shared: [
      "默认情况下 agent 在容器里工作，有自己的桌面和 Chrome，只能看到你共享的文件夹，看不到你的屏幕和登录状态。",
      "只有空间的所有者和管理员能使用屏幕和浏览器；成员可以运行命令。",
      "电脑要开着，不能睡眠。",
    ],
    updated: "更新日期：2026 年 12 月 30 日",
  },
};

export const CLIENTS = ["claude", "chatgpt", "cursor", "codex", "muse"] as const;
export type Client = (typeof CLIENTS)[number];

/** /use-cases/<client>. Menu names are each client's own; checked against its docs on the date above. */
export const clientGuides: Record<Client, Localized<ClientGuide>> = {
  claude: {
    en: {
      title: "Let Claude use your computer from the web or your phone",
      description: "Add Machine Space to Claude as a custom connector. Claude on the web, on the desktop and on your phone can then run commands, browse and use a screen on your own computer.",
      steps: [
        { text: "In Claude on the web, open Settings, then Connectors. Choose Add, then Add custom connector, and enter this URL:", mcp: true },
        { text: "Choose OAuth if Claude asks how to sign in, then connect and sign in to Machine Space. The connector also works in the Claude apps with the same account." },
        { text: "In Claude Code, run this instead, then sign in from /mcp:", command: "claude mcp add --transport http machine-space {mcp}" },
      ],
      ask: "Run the tests in /shares/my-site on studio-mac and tell me what failed.",
      know: [
        "Claude's Free plan allows one custom connector. On Team and Enterprise, an owner adds it first.",
        "Claude also has computer use of its own, in its desktop app on the computer you are using. Machine Space is for a computer you are away from, or one that several people's agents share.",
      ],
      docs: { label: "Custom connectors in Claude's help center", url: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
    },
    "zh-CN": {
      title: "让网页或手机上的 Claude 使用你的电脑",
      description: "把 Machine Space 作为自定义连接器加到 Claude，网页、桌面和手机上的 Claude 就能在你自己的电脑上运行命令、浏览网页、使用屏幕。",
      steps: [
        { text: "在 Claude 网页版打开设置里的 Connectors，点 Add，选 Add custom connector，填入这个地址：", mcp: true },
        { text: "Claude 询问登录方式时选 OAuth，然后连接并登录 Machine Space。用同一账号的 Claude 应用里也能使用。" },
        { text: "Claude Code 改用这条命令，然后在 /mcp 里登录：", command: "claude mcp add --transport http machine-space {mcp}" },
      ],
      ask: "在 studio-mac 上跑一遍 /shares/my-site 的测试，告诉我哪些失败了。",
      know: [
        "Claude 的 Free 套餐只能加一个自定义连接器。Team 和 Enterprise 要先由所有者添加。",
        "Claude 的桌面应用自带 computer use，操作的是你正在用的那台电脑。Machine Space 适合你不在旁边的电脑，或者几个人的 agent 共用的电脑。",
      ],
      docs: { label: "Claude 帮助中心：自定义连接器（英文）", url: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
    },
  },
  chatgpt: {
    en: {
      title: "Let ChatGPT use your computer",
      description: "Add Machine Space to ChatGPT as a custom MCP server. ChatGPT can then run commands, browse and use a screen on your own Mac, Windows or Linux computer.",
      steps: [
        { text: "On the web, open chatgpt.com/plugins, choose the plus button and then Add custom MCP server. Name it Machine Space and enter this Server URL:", mcp: true },
        { text: "Choose OAuth, confirm the warning about custom servers and select Create as a plugin." },
        { text: "Install the plugin and sign in to Machine Space. In a chat, type @ and choose it." },
      ],
      ask: "@Machine Space Which of my computers are online, and how much disk space does each have left?",
      know: [
        "ChatGPT asks you to confirm actions that can change something, such as running a command. Read the command before you approve it.",
        "In a workspace, an admin decides whether custom MCP servers are allowed.",
        "If ChatGPT uses its own browser instead, say in the prompt that it should use only Machine Space.",
      ],
      docs: { label: "Custom MCP servers in OpenAI's docs", url: "https://developers.openai.com/api/docs/guides/custom-mcp-server" },
    },
    "zh-CN": {
      title: "让 ChatGPT 使用你的电脑",
      description: "把 Machine Space 作为自定义 MCP 服务器加到 ChatGPT，它就能在你自己的 Mac、Windows 或 Linux 电脑上运行命令、浏览网页、使用屏幕。",
      steps: [
        { text: "在网页上打开 chatgpt.com/plugins，点加号，选 Add custom MCP server。名称填 Machine Space，Server URL 填：", mcp: true },
        { text: "认证方式选 OAuth，确认关于自定义服务器的风险提示，点 Create as a plugin。" },
        { text: "安装这个插件并登录 Machine Space。在对话里输入 @ 选中它。" },
      ],
      ask: "@Machine Space 我的哪些电脑在线？每台还剩多少磁盘空间？",
      know: [
        "运行命令等可能改动内容的操作，ChatGPT 会先请你确认。批准前先看清命令。",
        "在工作区里，能不能添加自定义 MCP 服务器由管理员决定。",
        "如果 ChatGPT 用了它自己的浏览器，在指令里说明只用 Machine Space。",
      ],
      docs: { label: "OpenAI 文档：自定义 MCP 服务器（英文）", url: "https://developers.openai.com/api/docs/guides/custom-mcp-server" },
    },
  },
  cursor: {
    en: {
      title: "Let Cursor run and test on another computer",
      description: "Add Machine Space to Cursor's mcp.json. Its agent can then build, test and use a browser on a second machine, such as a Linux box, a Windows PC or a computer with a GPU.",
      steps: [
        { text: "Add this to ~/.cursor/mcp.json for every project, or to .cursor/mcp.json in one project:", command: '{ "mcpServers": { "machine-space": { "url": "{mcp}" } } }' },
        { text: "Turn the server on in Cursor's MCP settings and sign in to Machine Space when it asks." },
      ],
      ask: "Use machine-space to clone this repository on linux-box, run the test suite there and compare the failures with my local run.",
      know: [
        "Cursor keeps editing the files on your own computer. The other computer has its own copy: use Git to move changes, or share a folder there with msc share.",
        "If the file already has servers, add only the machine-space entry to them.",
        "Cursor's hosted cloud agents don't read ~/.cursor/mcp.json. Add the server in Cursor's web app for them.",
      ],
      docs: { label: "MCP in Cursor's docs", url: "https://cursor.com/docs/mcp" },
    },
    "zh-CN": {
      title: "让 Cursor 在另一台电脑上运行和测试",
      description: "在 Cursor 的 mcp.json 里加上 Machine Space，它的 agent 就能在另一台机器上编译、测试和使用浏览器，比如 Linux 主机、Windows 电脑或带 GPU 的电脑。",
      steps: [
        { text: "所有项目都用，就加到 ~/.cursor/mcp.json；只给一个项目用，就加到项目里的 .cursor/mcp.json：", command: '{ "mcpServers": { "machine-space": { "url": "{mcp}" } } }' },
        { text: "在 Cursor 的 MCP 设置里打开这个服务器，提示时登录 Machine Space。" },
      ],
      ask: "用 machine-space 在 linux-box 上克隆这个仓库，跑一遍测试，和我本地的失败结果对比。",
      know: [
        "Cursor 编辑的仍是你自己电脑上的文件，另一台电脑上是另一份：用 Git 同步改动，或者在那台电脑上用 msc share 共享文件夹。",
        "文件里已经有其他服务器时，只把 machine-space 这一项加进去。",
        "Cursor 托管的云端 agent 不读取 ~/.cursor/mcp.json，要在 Cursor 网页版里添加。",
      ],
      docs: { label: "Cursor 文档：MCP（英文）", url: "https://cursor.com/docs/mcp" },
    },
  },
  codex: {
    en: {
      title: "Let Codex work on another computer",
      description: "Add Machine Space to Codex with two commands. Codex can then run builds and tests, browse and use a screen on another Mac, Windows or Linux computer.",
      steps: [
        { text: "Add the server:", command: "codex mcp add machine-space --url {mcp}" },
        { text: "Sign in to Machine Space:", command: "codex mcp login machine-space" },
        { text: "Codex CLI, the IDE extension and the ChatGPT desktop app on the same computer share this setting." },
      ],
      ask: "On windows-pc, use machine-space to check out my branch, run the build and fix what only fails on Windows.",
      know: [
        "Codex's own sandbox covers commands on the computer it runs on. What it runs through Machine Space is limited by the settings of the other computer.",
        "The container is Linux on every computer. For Windows or macOS builds, that computer needs host mode with shell on, which has no isolation.",
        "On a computer without a browser, add --no-browser to the login command.",
      ],
      docs: { label: "MCP in the Codex docs", url: "https://developers.openai.com/codex/mcp" },
    },
    "zh-CN": {
      title: "让 Codex 在另一台电脑上工作",
      description: "两条命令把 Machine Space 加到 Codex，它就能在另一台 Mac、Windows 或 Linux 电脑上编译、测试、浏览网页、使用屏幕。",
      steps: [
        { text: "添加服务器：", command: "codex mcp add machine-space --url {mcp}" },
        { text: "登录 Machine Space：", command: "codex mcp login machine-space" },
        { text: "同一台电脑上的 Codex CLI、IDE 扩展和 ChatGPT 桌面应用共用这个设置。" },
      ],
      ask: "用 machine-space 在 windows-pc 上切到我的分支，跑一遍构建，修好只在 Windows 上失败的问题。",
      know: [
        "Codex 自己的沙箱只管它所在电脑上的命令。通过 Machine Space 运行的命令，受另一台电脑的设置限制。",
        "不管什么电脑，容器里都是 Linux。要编译 Windows 或 macOS 程序，那台电脑得用 host mode 并打开 shell，没有隔离。",
        "电脑上没有浏览器时，登录命令加上 --no-browser。",
      ],
      docs: { label: "Codex 文档：MCP（英文）", url: "https://developers.openai.com/codex/mcp" },
    },
  },
  muse: {
    en: {
      title: "Let Muse use your computer at home, without Tailscale",
      description: "Ask Meta's Muse to add Machine Space as a custom connector. From your phone, Muse can then run commands, check on long jobs, browse and use a screen on your own Mac, Windows or Linux computer at home. No Tailscale, no VPN, no open ports.",
      steps: [
        { text: "Open Muse in the app or at muse.ai and start a new chat. Send this message:", command: "Create a custom connector for Machine Space. It is a remote MCP server over streamable HTTP at {mcp} and it signs in with OAuth." },
        { text: "When Muse shows the connector card, tap Connect, sign in to Machine Space and choose your machine space." },
        { text: "Muse tries the tools once. Approve each call in the Sentinel dialog when it asks." },
      ],
      ask: "What is running on studio-mac right now? Has my long job finished, and how much GPU memory is in use?",
      know: [
        "Muse works from its own computer in Meta's cloud, not on your home network, so it can't reach a computer at home by itself. Machine Space connects the two without Tailscale, a VPN or an open port: the computer dials out, and Muse's calls come back over that connection.",
        "Meta doesn't review custom connectors. Read the command in each Sentinel approval before you allow it.",
        "Muse also has a browser of its own. To use the one on your computer, say in the prompt that it should use Machine Space.",
        "To disconnect it, open Settings, then Connectors in Muse, or remove the computer from the space.",
      ],
      docs: { label: "How Muse works with Connectors, in Meta's help center", url: "https://www.meta.com/help/artificial-intelligence/1687253048996149/" },
    },
    "zh-CN": {
      title: "让 Muse 远程使用家里的电脑，不用 Tailscale",
      description: "在聊天里让 Meta 的 Muse 把 Machine Space 加成自定义连接器，手机上的 Muse 就能在你家里的 Mac、Windows 或 Linux 电脑上运行命令、查看长任务、浏览网页、使用屏幕。不用 Tailscale，不用 VPN，不开端口。",
      steps: [
        { text: "在 Muse 应用或 muse.ai 上新开一个对话，发送这段话：", command: "Create a custom connector for Machine Space. It is a remote MCP server over streamable HTTP at {mcp} and it signs in with OAuth." },
        { text: "Muse 显示连接器卡片后，点 Connect，登录 Machine Space，选择你的 machine space。" },
        { text: "Muse 会先试用一遍工具。Sentinel 弹出确认时，逐条批准。" },
      ],
      ask: "studio-mac 上现在在跑什么？我那个长任务跑完了吗？显存用了多少？",
      know: [
        "Muse 在 Meta 云端自己的电脑上工作，不在你家的网络里，自己连不到家里的电脑。Machine Space 不用 Tailscale、VPN 或开端口就能把两边连起来：电脑主动往外连，Muse 的调用顺着这条连接回来。",
        "Meta 不审核自定义连接器。在 Sentinel 里批准之前，先看清要执行的命令。",
        "Muse 自己也有浏览器。想用你电脑上的浏览器，在指令里说明要用 Machine Space。",
        "要断开，在 Muse 的设置里打开 Connectors，或者在空间里删除这台电脑。",
      ],
      docs: { label: "Meta 帮助中心：Muse 如何使用连接器（英文）", url: "https://www.meta.com/help/artificial-intelligence/1687253048996149/" },
    },
  },
};
