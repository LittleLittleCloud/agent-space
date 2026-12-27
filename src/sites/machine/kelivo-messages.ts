import type { Locale } from "../../i18n";

type Step = { title: string; body: string; command?: string; /** Shows the MCP address, then `after`. */ mcp?: boolean; after?: string };

/** Strings of /use-cases/kelivo. Button names are Kelivo's own. */
const en = {
  title: "How to use Kelivo and Machine Space to develop on a remote machine",
  link: "How to use Kelivo and Machine Space to develop on a remote machine →",
  lead: "Connect Kelivo, an open-source AI client for iOS and Android, to Machine Space. The model can then read code, change it and run tests on your computer or server. No open ports, no VPN.",
  setup: "Setup",
  steps: [
    { title: "Pair the machine", body: "Run this on the machine, sign in here, add a computer to a machine space and enter the code. Needs Docker by default." },
    { title: "Share the project", body: "Available as /shares/my-site. Read-only without --write.", command: "msc share ~/repos/my-site --write" },
    {
      title: "Connect Kelivo",
      body: "Add MCP, Transport HTTP, Server URL:",
      mcp: true,
      after: "Save, tap Sign in with OAuth and choose the space. Turn the server on for your assistant and pick a model that can call tools.",
    },
  ] as Step[],
  askTitle: "Example prompt",
  ask: "In /shares/my-site, fix the failing tests on a new branch, run the full suite and show me the diff.",
  knowTitle: "Notes",
  know: [
    "Long commands keep running with the phone locked.",
    "~/.ssh and your Git sign-in are not in the container. Push from the machine.",
    "The container runs Linux. On macOS or Windows, reinstall dependencies inside it if needed. Xcode and other native tools need host mode, which has no isolation.",
    "To confirm each command, set the tools to Require approval in Kelivo.",
    "The machine must be on and awake.",
  ],
  more: "Blog post",
  moreUrl: "https://littlelittlecloud.com/blog/en/kelivo-remote-development",
};

const zh: typeof en = {
  title: "如何用 Kelivo 和 Machine Space 在远程机器上开发",
  link: "如何用 Kelivo 和 Machine Space 在远程机器上开发 →",
  lead: "把 Kelivo（开源 AI 客户端，支持 iOS 和 Android）连到 Machine Space，模型就能在你的电脑或服务器上看代码、改代码、跑测试。不用开端口，不用配 VPN。",
  setup: "设置",
  steps: [
    { title: "配对机器", body: "在机器上运行下面的命令，在这里登录，给 machine space 添加电脑，填入配对码。默认需要 Docker。" },
    { title: "共享项目文件夹", body: "在容器里是 /shares/my-site。不加 --write 就是只读。", command: "msc share ~/repos/my-site --write" },
    {
      title: "连接 Kelivo",
      body: "点“添加 MCP”，传输类型选 HTTP，服务器地址填：",
      mcp: true,
      after: "保存后点“OAuth 登录”，选择空间。为当前助手启用这个服务器，并选一个支持工具调用的模型。",
    },
  ],
  askTitle: "示例指令",
  ask: "在 /shares/my-site 新开一个分支，修好失败的测试，跑一遍全部测试，把 diff 给我看。",
  knowTitle: "注意",
  know: [
    "手机锁屏后，长命令会继续跑。",
    "容器里没有 ~/.ssh 和 Git 登录状态，推送要在机器上做。",
    "容器里是 Linux。机器是 macOS 或 Windows 时，依赖可能要在容器里重装。Xcode 等本机工具要用 host mode，它没有隔离。",
    "想逐条确认命令，在 Kelivo 里把工具设为“需要审批”。",
    "机器要开着，不能睡眠。",
  ],
  more: "博客文章",
  moreUrl: "https://littlelittlecloud.com/blog/zh/kelivo-remote-development",
};

export const kelivoMessages: Record<Locale, typeof en> = { en, "zh-CN": zh };
