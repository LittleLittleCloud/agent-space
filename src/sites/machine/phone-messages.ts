import type { Locale } from "../../i18n";

type Step = { title: string; body: string; command?: string; /** Shows the MCP address. */ mcp?: boolean };

/** Strings of /use-cases/phone. The scene is an example, and says so. */
const en = {
  title: "Code on your own computer from your phone",
  link: "Use case: code on your own computer from your phone →",
  lead: "Say what to change in an AI app on your phone, and the commands run on your computer at home. No open ports, no VPN.",
  sceneTitle: "For example",
  scene: "You're out to dinner when a friend writes that the menu on your site won't open on a phone. The project is on the computer at home, and all you have is your phone. You open an AI app such as Kelivo:",
  you: "You",
  agent: "Agent",
  chat: [
    ["you", "The menu on my site won't open on phones. The code is in /shares/my-site. Find out why."],
    ["agent", "On narrow screens the page header covers the menu button, so taps never reach it. I can fix that in the header's stylesheet."],
    ["you", "Do it on a new branch, run the tests and show me the diff."],
    ["agent", "Fixed and committed on fix-mobile-menu. The tests pass. Here is the diff: …"],
  ] as ["you" | "agent", string][],
  after: "Back home, you look the branch over on the computer and push it.",
  setup: "Set it up once",
  steps: [
    { title: "Pair the computer", body: "Run this on it, then sign in here, add a computer to a machine space and enter the code. The default container mode needs Docker." },
    { title: "Share the project", body: "The agent sees only the folders you share. This one shows up as /shares/my-site; without --write it is read-only.", command: "msc share ~/repos/my-site --write" },
    { title: "Connect the app on your phone", body: "Any app that supports remote MCP servers with OAuth will do. Add this address, sign in and choose the space.", mcp: true },
  ] as Step[],
  kelivo: "In Kelivo (iOS and Android): Add MCP, Transport HTTP, paste the address as Server URL, save, then Sign in with OAuth. Leave the OAuth settings on automatic, and turn the server on for your assistant. Pick a model that can call tools.",
  knowTitle: "Good to know",
  know: [
    "Long commands keep running when you lock your phone. Ask for the result later.",
    "The keys in your ~/.ssh and your Git sign-in stay out of the container, which is why the push happens at the computer.",
    "The container runs Linux. On a Mac or Windows computer, dependencies may need installing again inside it, and tools like Xcode need host mode, which has no isolation.",
    "In your app, make tools ask for approval before they run. Every command is also in the space's activity log.",
    "The computer has to be on and awake.",
  ],
  more: "Read the blog post",
  moreUrl: "https://littlelittlecloud.com/blog/en/machine-space-phone",
};

const zh: typeof en = {
  title: "用手机在自己的电脑上开发",
  link: "使用场景：用手机在自己的电脑上开发 →",
  lead: "在手机上的 AI 应用里说要改什么，命令在你家里的电脑上执行。不用开端口，也不用配 VPN。",
  sceneTitle: "举个例子",
  scene: "你在外面吃饭，朋友发来消息：你的网站在手机上菜单点不开。项目在家里的电脑上，你手边只有手机。你打开 Kelivo 这样的 AI 应用：",
  you: "你",
  agent: "Agent",
  chat: [
    ["you", "我的网站在手机上菜单点不开，代码在 /shares/my-site，看看是什么原因。"],
    ["agent", "窄屏幕上，页头盖住了菜单按钮，所以点不到。改一下页头的样式就能修好。"],
    ["you", "新开一个分支改，跑一遍测试，把 diff 给我看。"],
    ["agent", "修好了，已提交到 fix-mobile-menu 分支，测试通过。diff 如下：……"],
  ],
  after: "回到家，你在电脑上看过这个分支，再推送。",
  setup: "只需设置一次",
  steps: [
    { title: "配对电脑", body: "在电脑上运行下面的命令，然后在这里登录，给 machine space 添加电脑，填入配对码。默认的 container mode 需要 Docker。" },
    { title: "共享项目文件夹", body: "agent 只能看到你共享的文件夹。下面这个在容器里是 /shares/my-site；不加 --write 就是只读。", command: "msc share ~/repos/my-site --write" },
    { title: "在手机应用里连接", body: "支持远程 MCP 和 OAuth 登录的应用都可以。添加这个地址，登录并选择空间。", mcp: true },
  ],
  kelivo: "以 Kelivo（iOS 和 Android）为例：点“添加 MCP”，传输类型选 HTTP，服务器地址填上面的地址，保存后点“OAuth 登录”。OAuth 设置保持“自动”，再为当前助手启用这个服务器。模型要选支持工具调用的。",
  knowTitle: "需要知道的",
  know: [
    "跑得久的命令在你锁屏后也会继续，之后再问结果就行。",
    "你 ~/.ssh 里的密钥和 Git 登录状态不会进入容器，所以推送要回到电脑上做。",
    "容器里是 Linux。电脑是 Mac 或 Windows 时，依赖可能要在容器里重新安装；Xcode 这类工具要用 host mode，它没有隔离。",
    "在手机应用里把工具设为执行前需要审批。每条命令也都记在空间的活动记录里。",
    "电脑要开着，不能睡眠。",
  ],
  more: "阅读博客文章",
  moreUrl: "https://littlelittlecloud.com/blog/zh/machine-space-phone",
};

export const phoneMessages: Record<Locale, typeof en> = { en, "zh-CN": zh };
