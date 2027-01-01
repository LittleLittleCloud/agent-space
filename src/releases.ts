import type { Localized } from "./i18n";

export type Release = {
  /** Matches the git tag that deploys it, e.g. "v0.2.0". */
  version: string;
  /** YYYY-MM-DD */
  date: string;
  notes: Localized<string[]>;
};

/**
 * Release notes shown at /releases, newest first. Add an entry in the same
 * pull request that prepares a release, before tagging it.
 */
export const RELEASES: Release[] = [
  {
    version: "v0.37.10",
    date: "2027-01-01",
    notes: {
      en: ["Machine Space has a guide to letting Meta's Muse use your computer at home, without Tailscale, at /use-cases/muse."],
      "zh-CN": ["Machine Space 新增指南：不用 Tailscale，让 Meta 的 Muse 远程使用家里的电脑，见 /use-cases/muse。"],
    },
  },
  {
    version: "v0.37.9",
    date: "2027-01-01",
    notes: {
      en: ["Baby Log: every feed can record how long it took, bottles and solids included. Pick it when you log a bottle, add or change it by editing any feed, or tell your agent. The log shows it next to the feed."],
      "zh-CN": ["Baby Log：每次喂奶都可以记录喂了多久，瓶喂和辅食也可以。记录瓶喂时可以直接选，其他喂奶记录可以在编辑时补上或修改，也可以告诉你的 agent。记录列表会显示时长。"],
    },
  },
  {
    version: "v0.37.8",
    date: "2026-12-30",
    notes: {
      en: ["Machine Space has setup guides for Claude, ChatGPT, Cursor and Codex, and comparisons with Desktop Commander, MCP Desk and local MCP servers. The front page links to them."],
      "zh-CN": ["Machine Space 新增 Claude、ChatGPT、Cursor 和 Codex 的设置指南，以及与 Desktop Commander、MCP Desk 和本地 MCP 服务器的对比，首页有入口。"],
    },
  },
  {
    version: "v0.37.7",
    date: "2026-12-30",
    notes: {
      en: [
        "Machine Space has a pricing page at /pricing: Free has 5 computers and 2,000 commands a month; Pro has up to 20 computers, no monthly command limit and the remote desktop.",
        "Machine Space: a guide to adding computer use and browser use to any agent that supports MCP, and a clearer front page. The front page now says correctly that in container mode agents always have the container's own screen and browser.",
        "Machine Space has a summary for AI assistants at /llms.txt. On every site, addresses that start with /zh-CN lead to the Chinese pages.",
      ],
      "zh-CN": [
        "Machine Space 新增价格页 /pricing：Free 有 5 台电脑、每月 2000 条命令；Pro 最多 20 台电脑，命令不限次数，含远程桌面。",
        "Machine Space 新增指南：给任何支持 MCP 的 agent 加上 computer use 和 browser use。首页说明更清楚，并更正了一处：容器模式下，agent 始终可以使用容器自己的屏幕和浏览器。",
        "Machine Space 在 /llms.txt 提供给 AI 助手看的简介。所有网站上以 /zh-CN 开头的地址会转到中文页面。",
      ],
    },
  },
  {
    version: "v0.37.6",
    date: "2026-12-29",
    notes: {
      en: [
        "Machine Space (msc 0.27.3): on Windows, msc update and msc restart now really stop the running msc, and say which process is in the way when they can't. On every system they report success only once the new version runs, and say that the container is rebuilt.",
        "Updating from 0.27.2 or older on Windows can still leave the old msc running once: run msc update a second time and it restarts the service.",
        "The msc terminal UI has a Remove page for each machine on the computer. It says what is deleted and what is kept, and asks first.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.27.3）：在 Windows 上，msc update 和 msc restart 现在会真正停掉正在运行的 msc；停不掉时会说明是哪个进程。在所有系统上，都要等新版本运行起来才显示成功，并提示容器会重建。",
        "在 Windows 上从 0.27.2 或更早的版本更新时，旧的 msc 仍可能留着没停：再运行一次 msc update，它会重启服务。",
        "msc 终端界面为电脑上的每台机器增加了 Remove 页面，会说明删除什么、保留什么，并先请你确认。",
      ],
    },
  },
  {
    version: "v0.37.5",
    date: "2026-12-29",
    notes: {
      en: [
        "Machine Space (msc 0.27.2): a job that never started or never ended no longer keeps its place among the 4 that can run at once. msc notices when nothing runs a job any more and marks it lost, and exec_kill always ends a job or says that it couldn't.",
        "On Windows, a job in host mode ends when its command does, even if a program it started keeps running, and a status file that is in use for a moment no longer leaves a job stuck.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.27.2）：没启动成功或一直不结束的任务，不再占着同时运行 4 个任务的名额。任务背后的进程已经不在时，msc 会发现并标为 lost；exec_kill 要么结束任务，要么明确说没能结束。",
        "在 Windows 上，host mode 的任务在命令结束时就结束，即使它启动的程序还在运行；状态文件短暂被占用也不会再让任务卡住。",
      ],
    },
  },
  {
    version: "v0.37.4",
    date: "2026-12-29",
    notes: {
      en: ["App Space, Baby Log and Machine Space each have their own icon at the standard address, so apps that list them as connectors can show it."],
      "zh-CN": ["App Space、宝宝日志和 Machine Space 在标准地址提供各自的图标，把它们列为连接器的应用可以正确显示。"],
    },
  },
  {
    version: "v0.37.3",
    date: "2026-12-29",
    notes: {
      en: ["App Space and Baby Log: the descriptions agents see for each tool now say only what the tool does. Advice on how to work with a space is in the guide agents read when they open it."],
      "zh-CN": ["App Space 和宝宝日志：agent 看到的工具说明现在只写工具做什么，使用建议统一放在打开空间时读取的指南里。"],
    },
  },
  {
    version: "v0.37.2",
    date: "2026-12-29",
    notes: {
      en: ["Machine Space and Baby Log: the tool that agents use in a space they just created now describes that product's own tools.", "Claude plugins for Machine Space and Baby Log are in our plugin marketplace.", "Privacy policy: it now covers these plugins and says what we store about a shared computer, and that screenshots are not kept."],
      "zh-CN": ["Machine Space 和宝宝日志：agent 在刚创建的空间里使用的工具，说明改为对应该产品自己的工具。", "我们的插件市场新增 Machine Space 和宝宝日志的 Claude 插件。", "隐私政策：涵盖这些插件，并写明共享电脑会保存哪些信息，以及不保存截图。"],
    },
  },
  {
    version: "v0.37.1",
    date: "2026-12-29",
    notes: {
      en: ["Machine Space: the Free plan has 5 computers instead of 1. App Space and Baby Log have no changes."],
      "zh-CN": ["Machine Space：Free 套餐从 1 台电脑改为 5 台。App Space 和宝宝日志没有变化。"],
    },
  },
  {
    version: "v0.37.0",
    date: "2026-12-29",
    notes: {
      en: [
        "From December 30 (UTC), App Space, Baby Log and Machine Space each have a Free and a Pro plan. You start on Free and pay nothing unless you subscribe. The starter credit ends then.",
        "App Space Free: 3 apps, and each month 10,000 runs and 100 publishes of code; 200 MB of files; 1 scheduled action, at most once an hour. Pro: up to 20 apps.",
        "Baby Log Free: everything, with 1 GB for photos and videos. Pro: more storage.",
        "Machine Space Free: 1 computer and 2,000 commands a month, without the remote desktop. Pro: up to 20 computers, with the remote desktop.",
        "If you have more than Free allows, nothing is deleted: on the Usage page you choose which apps or computer keep working.",
        "Usage page: see your plan and what you have used, subscribe to Pro for a month or a year, add credit, and manage or cancel your subscription. Stripe handles the payments; it does not sell in every country.",
        "You get an email when 80% and 100% of your plan is used.",
        "Terms of service and refund rules are at /terms.",
      ],
      "zh-CN": [
        "从 12 月 30 日（UTC）起，App Space、宝宝日志和 Machine Space 各有 Free 和 Pro 两种套餐。所有人从 Free 开始，不订阅就不收费。赠金同时结束。",
        "App Space Free：3 个应用，每月 1 万次运行、100 次代码发布，200 MB 文件，1 个定时操作（最多每小时一次）。Pro：最多 20 个应用。",
        "宝宝日志 Free：全部功能，照片和视频共 1 GB。Pro：更多存储。",
        "Machine Space Free：1 台电脑，每月 2000 条命令，不含远程桌面。Pro：最多 20 台电脑，含远程桌面。",
        "超出 Free 的内容不会删除：可以在用量页选择哪些应用或哪台电脑继续使用。",
        "用量页：可以查看套餐和用量，按月或按年订阅 Pro，充值，管理或取消订阅。付款由 Stripe 处理，有些国家和地区暂时不能购买。",
        "套餐用到 80% 和 100% 时会发邮件提醒。",
        "服务条款和退款规则见 /zh/terms。",
      ],
    },
  },
  {
    version: "v0.36.0",
    date: "2026-12-27",
    notes: {
      en: [
        "App Space: your credit is now one balance for all Little Little Cloud products. Everyone starts it with $2; nothing is charged yet.",
        "App Space, Usage page: the bill is updated about once an hour and starts with today's usage. Earlier usage is no longer on it.",
        "App Space: instead of days an app was active, the bill counts the versions of its code used each day ($0.005 each). An app whose code does not change costs the same as before.",
      ],
      "zh-CN": [
        "App Space：额度改为 Little Little Cloud 所有产品共用一份余额，每人从 2 美元赠金开始；现在仍不收费。",
        "App Space 用量页：账单大约每小时更新一次，从今天的用量开始算，之前的用量不再显示。",
        "App Space：账单不再按应用活跃天数计算，改为按每天用到的代码版本数计算（每个 0.005 美元）。代码不变的应用，费用和以前一样。",
      ],
    },
  },
  {
    version: "v0.35.1",
    date: "2026-12-27",
    notes: {
      en: ["Privacy policy: to get, correct or delete your data, email support@littlelittlecloud.com.", "Agent Space: shorter introduction page."],
      "zh-CN": ["隐私政策：如需获取、更正或删除你的数据，请发邮件到 support@littlelittlecloud.com。", "Agent Space：精简了介绍页。"],
    },
  },
  {
    version: "v0.35.0",
    date: "2026-12-27",
    notes: {
      en: [
        "The app builder is now called App Space and lives at appspace.littlelittlecloud.com. Agent Space is the name of the base it shares with Baby Log and Machine Space; agentspace.littlelittlecloud.com introduces it. Links to your apps and invitations on the old address lead to the new one.",
        "App Space: sign in again on the new address. Your apps, their data and members are all there.",
        "App Space: connect your agents again. Remove the old connector, add https://appspace.littlelittlecloud.com/mcp (or the address on the space's page) and approve access.",
        "App Space on your phone: add appspace.littlelittlecloud.com to your home screen, turn on notifications there, and remove the old icon.",
        "The Claude plugin is now app-space. If you installed it from our marketplace, update the marketplace and it changes over by itself; then sign in again. New installs: claude plugin install app-space@agent-space.",
        "Public pages on every site have an address in each language: Chinese ones start with /zh.",
        "Sign-in emails and invitations carry the name of the product they come from.",
      ],
      "zh-CN": [
        "用 agent 写应用的产品改名为 App Space，地址是 appspace.littlelittlecloud.com。Agent Space 是 App Space、宝宝日志和 Machine Space 共同的基础；agentspace.littlelittlecloud.com 是它的介绍页。旧地址上的应用链接和邀请链接会转到新地址。",
        "App Space：请在新地址重新登录。你的应用、数据和成员都在。",
        "App Space：请重新连接 agent。删除旧的连接器，添加 https://appspace.littlelittlecloud.com/mcp（或空间页面上的地址），再授权。",
        "手机上的 App Space：把 appspace.littlelittlecloud.com 添加到主屏幕，在那里开启通知，再删除旧图标。",
        "Claude 插件改名为 app-space。从我们的市场安装的，更新市场后会自动换过来，然后重新登录即可。新安装：claude plugin install app-space@agent-space。",
        "每个网站的公开页面都有各语言的地址：中文页面以 /zh 开头。",
        "登录邮件和邀请邮件会写明来自哪个产品。",
      ],
    },
  },
  {
    version: "v0.34.0",
    date: "2026-12-27",
    notes: {
      en: ["Machine Space: a guide to developing on a remote machine from your phone with Kelivo, at /use-cases/kelivo. Agent Space and Baby Log have no changes."],
      "zh-CN": ["Machine Space：新增教程，介绍如何在手机上用 Kelivo 在远程机器上开发，见 /use-cases/kelivo。Agent Space 和 Baby Log 没有变化。"],
    },
  },
  {
    version: "v0.33.0",
    date: "2026-12-26",
    notes: {
      en: [
        "Agent Space: agents now connect through one shared sign-in, auth.littlelittlecloud.com, as they already do for Machine Space and Baby Log. Every agent connected to Agent Space has to be connected again once: reconnect it in the agent's app, sign in with the email you use here and choose your spaces. If no sign-in page opens, remove the connector and add the same address again.",
        "Your apps, their data, members and website sign-in stay as they are.",
        "The privacy policy now covers the shared sign-in service: it keeps your email address and name, and the access tokens of the agents you connect.",
      ],
      "zh-CN": [
        "Agent Space：agent 改为通过统一的登录服务 auth.littlelittlecloud.com 连接，和 Machine Space、Baby Log 一样。每个已连接 Agent Space 的 agent 都要重新连接一次：在它的应用里重新连接，用你在这里使用的邮箱登录，再选择空间。如果没有弹出登录页，请删除连接器，再用同一个地址重新添加。",
        "应用、应用里的数据、成员和网页登录都不变。",
        "隐私政策加入了统一登录服务的说明：它保存你的邮箱地址和名字，以及你连接的 agent 的访问令牌。",
      ],
    },
  },
  {
    version: "v0.32.0",
    date: "2026-12-26",
    notes: {
      en: [
        "Baby Log: agents now connect through one shared sign-in, auth.littlelittlecloud.com. Every agent connected to Baby Log has to be connected again once: reconnect it in the agent's app, sign in with the email you use here and choose your baby log. If no sign-in page opens, remove the connector and add the same address again.",
        "Your records, photos, members and website sign-in stay as they are. Agent Space is not affected yet.",
      ],
      "zh-CN": [
        "Baby Log：agent 改为通过统一的登录服务 auth.littlelittlecloud.com 连接。每个已连接 Baby Log 的 agent 都要重新连接一次：在它的应用里重新连接，用你在这里使用的邮箱登录，再选择宝宝日志。如果没有弹出登录页，请删除连接器，再用同一个地址重新添加。",
        "记录、照片、成员和网页登录都不变。Agent Space 暂时不受影响。",
      ],
    },
  },
  {
    version: "v0.31.0",
    date: "2026-12-26",
    notes: {
      en: [
        "Machine Space: agents now connect through one shared sign-in, auth.littlelittlecloud.com. Every agent connected to Machine Space has to be connected again once: reconnect it in the agent's app, sign in with the email you use here and choose your space. If no sign-in page opens, remove the connector and add the same address again.",
        "Your spaces, computers and website sign-in stay as they are. Agent Space and Baby Log are not affected yet.",
      ],
      "zh-CN": [
        "Machine Space：agent 改为通过统一的登录服务 auth.littlelittlecloud.com 连接。每个已连接 Machine Space 的 agent 都要重新连接一次：在它的应用里重新连接，用你在这里使用的邮箱登录，再选择空间。如果没有弹出登录页，请删除连接器，再用同一个地址重新添加。",
        "空间、电脑和网页登录都不变。Agent Space 和 Baby Log 暂时不受影响。",
      ],
    },
  },
  {
    version: "v0.30.2",
    date: "2026-12-25",
    notes: {
      en: ["Groundwork for one shared sign-in across Agent Space, Baby Log and Machine Space. It is not turned on: signing in and your connected agents work as before."],
      "zh-CN": ["为 Agent Space、Baby Log 和 Machine Space 共用一套登录做准备。目前还没有启用，登录和已连接的 agent 都和以前一样。"],
    },
  },
  {
    version: "v0.30.1",
    date: "2026-12-23",
    notes: {
      en: [
        "Machine Space (msc 0.27.1): with several instances on a computer, the terminal UI no longer offers to switch an instance between container and host mode, as msc set mode already refused; each instance keeps the mode it was paired in.",
        "When new settings can't be applied, for example switching back to container mode while Docker isn't running, the machine no longer keeps working on its previous settings (which could be host mode, directly on the computer). It has no backend until the new settings start, and stops retrying every few seconds.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.27.1）：一台电脑上有多个实例时，终端界面不再提供在 container 和 host 之间切换的按钮（msc set mode 本来就会拒绝），每个实例保持配对时的模式。",
        "新设置应用失败时（比如 Docker 没运行时切回 container mode），机器不再沿用之前的设置继续工作（之前可能是直接在电脑上的 host mode），而是在新设置启动前不运行任何东西，也不再每隔几秒重试一次。",
      ],
    },
  },
  {
    version: "v0.30.0",
    date: "2026-12-23",
    notes: {
      en: [
        "Machine Space (msc 0.27): one computer can hold several machines, each paired on its own and possibly in a different space: at most one in host mode and any number of work containers. msc pair --container adds another container (msc pair --host the host one), msc instances lists them, msc remove and msc rename manage them, and commands about one take -i <name>. The service runs them all, one process each, and they share msc's downloads.",
        "Containers on one computer split Docker's memory and CPUs evenly unless set by hand, and the GPU is on for one at a time (msc set gpu shared turns it on alongside others knowingly, since their GPU memory isn't kept apart). Cards and status show which machines of a space are on the same computer; machines in different spaces can't be matched up. With shell on, a host instance can see the computer's other instances, so msc asks first and the terminal UI says so.",
        "An existing pairing moves into the new layout by itself. Its container keeps its name and is recreated once (as with every msc update); an older msc started afterwards finds it moved and says so instead of reconnecting.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.27）：一台电脑可以放多台机器，每台单独配对，可以加入不同的 space：最多一个主机模式，工作容器不限个数。msc pair --container 再加一个容器（msc pair --host 加主机那台），msc instances 列出它们，msc remove 和 msc rename 管理它们，针对某一台的命令加 -i <名字>。后台服务把它们全部运行起来，每台一个进程，共用 msc 下载的东西。",
        "同一台电脑上的容器默认平分 Docker 的内存和 CPU（手动设置的除外）；GPU 同一时间只给一台用（msc set gpu shared 可以明确地和其他容器共用，它们的显存互不隔离）。卡片和 status 会显示同一个 space 里哪些机器在同一台电脑上；不同 space 的机器对不上。主机实例开了 shell 就能看到这台电脑上的其他实例，所以 msc 会先确认，终端界面也会一直提示。",
        "已有的配对会自动搬到新的目录结构。容器名字不变，会重建一次（和每次 msc 更新一样）；之后再启动旧版 msc，它会发现配对已搬走并给出提示，而不是重新连接。",
      ],
    },
  },
  {
    version: "v0.29.0",
    date: "2026-12-22",
    notes: {
      en: [
        "Machine Space (msc 0.26): in container mode, the power tool acts on the machine's work container only, never the computer. Restart restarts the container (its jobs end; the desktop and Chrome start again on first use) and shut down stops it until the next command, computer or browser call or remote desktop. Sleep and lock act on the computer itself, so only host mode has them, as before.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.26）：在容器模式下，电源操作只作用于这台机器的工作容器，不再影响整台电脑。重启只重启容器（里面的任务会结束，桌面和 Chrome 在下次使用时重新启动），关机只停止容器，下一次运行命令、电脑或浏览器操作、打开远程桌面时会自动启动。睡眠和锁屏作用于电脑本身，所以和以前一样只有主机模式才有。",
      ],
    },
  },
  {
    version: "v0.28.1",
    date: "2026-12-22",
    notes: {
      en: [
        "Machine Space (msc 0.25.1): on macOS and Windows, the work container's memory and CPUs come from Docker Desktop's VM, not the whole computer. A 48 GB Mac whose Docker VM has 8 GB now shows (and limits the container to) about 6 GB, not 36 GB that the container could never get. Give the VM more in Docker Desktop's settings.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.25.1）：在 macOS 和 Windows 上，工作容器的内存和 CPU 按 Docker Desktop 虚拟机的大小来算，而不是整台电脑。一台 48 GB 的 Mac，如果 Docker 虚拟机只有 8 GB，现在会显示（并限制容器使用）约 6 GB，而不是容器根本拿不到的 36 GB。要更多，在 Docker Desktop 的设置里给虚拟机加。",
      ],
    },
  },
  {
    version: "v0.28.0",
    date: "2026-12-22",
    notes: {
      en: [
        "Machine Space (msc 0.25): each computer's card says what the space's agents can use there, by mode: in container mode the work container's memory and CPUs (shared with anything else on that computer) and the disk it takes (image, home and shared folder); in host mode the whole computer and its free disk. The status tool reports the same, so an agent can check before installing something large. msc status and the terminal UI show it too.",
        "The work container's memory and CPUs can be set at the computer: msc set memory 8g, msc set cpus 4, or auto (75% of the memory and all CPUs but one, as before).",
      ],
      "zh-CN": [
        "Machine Space（msc 0.25）：每台电脑的卡片按模式显示 space 的 agent 在那里能用多少：容器模式下是工作容器的内存和 CPU（与那台电脑上的其他东西共用），以及它占用的磁盘（镜像、home 和专属目录）；主机模式下是整台电脑和剩余磁盘。status 工具也返回这些，agent 装大东西之前可以先看够不够。msc status 和终端界面也会显示。",
        "工作容器的内存和 CPU 可以在电脑上设置：msc set memory 8g、msc set cpus 4，或者 auto（和以前一样：内存的 75%，CPU 核数减 1）。",
      ],
    },
  },
  {
    version: "v0.27.0",
    date: "2026-12-22",
    notes: {
      en: [
        "Machine Space (msc 0.24): each computer has one mode, chosen there with msc set mode container|host. Container mode (the default) has everything in the work container: commands, a desktop for computer use that members can watch as a remote desktop, and Chrome for browser use, with no separate switches; Chrome downloads the first time the browser is used. Host mode works directly on the computer (for a VM or a dedicated computer), and shell, computer and browser are each turned on there: msc set shell|computer|browser on. With shell off, it runs no commands and only lends its screen or browser.",
        "Existing computers keep working: one that ran commands directly (msc allow shell) is in host mode, every other one in container mode. msc allow, msc deny and msc set desktop still work and say what they are now.",
      ],
      "zh-CN": [
        "Machine Space（msc 0.24）：每台电脑只有一个模式，在电脑上用 msc set mode container|host 选择。容器模式（默认）里所有东西都在工作容器里：运行命令、给电脑操作用的桌面（成员可以通过远程桌面观看），以及给浏览器操作用的 Chrome，不再需要分别打开；Chrome 在第一次用浏览器时下载。主机模式直接在电脑上工作（适合虚拟机或专用电脑），shell、电脑操作和浏览器在电脑上分别打开：msc set shell|computer|browser on。shell 关着时，这台电脑不运行命令，只借出屏幕或浏览器。",
        "已有的电脑照常工作：原来直接运行命令的（msc allow shell）会是主机模式，其他的都是容器模式。msc allow、msc deny 和 msc set desktop 仍然可用，会提示现在对应的命令。",
      ],
    },
  },
  {
    version: "v0.26.4",
    date: "2026-12-22",
    notes: {
      en: ["Machine Space has a light mode. The button in the title bar switches between auto (follow the system), light and dark, and this browser remembers your choice."],
      "zh-CN": ["Machine Space 有浅色模式了。标题栏上的按钮可以在自动（跟随系统）、浅色和深色之间切换，这个浏览器会记住你的选择。"],
    },
  },
  {
    version: "v0.26.3",
    date: "2026-12-22",
    notes: {
      en: ["Machine Space: the remote desktop shows its picture in Safari and in every browser on iPhone and iPad; before, the screen stayed black there."],
      "zh-CN": ["Machine Space：远程桌面在 Safari 以及 iPhone、iPad 上的所有浏览器里都能正常显示画面了，之前在这些浏览器里是一片黑。"],
    },
  },
  {
    version: "v0.26.2",
    date: "2026-12-22",
    notes: {
      en: ["Machine Space: computers connected since before v0.26 reconnect once on their own, so the remote desktop and the browser in the container show up for them (Open remote desktop on the machine card)."],
      "zh-CN": ["Machine Space：v0.26 之前就连着的电脑会自动重连一次，这样远程桌面和容器里的浏览器就能正常显示（机器卡片上的「打开远程桌面」）。"],
    },
  },
  {
    version: "v0.26.1",
    date: "2026-12-22",
    notes: {
      en: ["Machine Space: computers that were connected during the v0.26.0 update showed offline until they reconnected. They show online again."],
      "zh-CN": ["Machine Space：v0.26.0 更新时已连接的电脑，在重新连接之前一直显示离线。现在会正常显示在线。"],
    },
  },
  {
    version: "v0.26.0",
    date: "2026-12-22",
    notes: {
      en: [
        "Machine Space: a remote desktop for the work container. On the computer, msc set desktop on gives the container a desktop that the agent's computer tool works on, and members watch it live from the machine card (Open remote desktop). Owners and admins can take over the mouse and keyboard; the clipboard syncs both ways, sound can be turned on, and phones get a keyboard button.",
        "Machine Space: msc set browser on puts Chrome on that desktop, and the browser tool drives it there (sandboxed, with its own logins kept across restarts). When a site needs a person (a sign-in, a captcha), browser handoff gives the remote desktop link to step in.",
        "msc 0.23: jobs in the container are run by msc itself; the connector no longer waits on a stuck Docker credential helper after rebuilding its image.",
      ],
      "zh-CN": [
        "Machine Space：工作容器有了远程桌面。在电脑上执行 msc set desktop on，容器里就会有一个桌面，agent 的 computer 工具在上面操作；成员在机器卡片上点「打开远程桌面」就能实时观看。所有者和管理员可以接管键盘鼠标，剪贴板双向同步，可以打开声音，手机上有键盘按钮。",
        "Machine Space：msc set browser on 会在这个桌面上装好 Chrome，browser 工具就在里面操作（沙箱隔离，登录状态单独保存，重启后保留）。遇到需要人来处理的情况（登录、验证码），browser handoff 会给出远程桌面链接，由人接手。",
        "msc 0.23：容器里的任务改由 msc 自己管理；重建镜像后，connector 不会再因为 Docker 的凭据助手卡住而一直连不上。",
      ],
    },
  },
  {
    version: "v0.25.0",
    date: "2026-12-21",
    notes: {
      en: [
        "Head circumference log: record it on its own from More → Head circumference or by telling your agent (\"her head is 38 cm\"). Trends shows a chart and a Head column, including values already saved with a weigh-in or height. New agent tool: log_head; summarize reports the latest head circumference.",
      ],
      "zh-CN": [
        "头围记录：点「更多 → 头围」，或者告诉 agent「头围 38 厘米」，就能单独记录。趋势页新增头围曲线和表格列，之前称体重、量身高时一起记的头围也会显示。新增 agent 工具 log_head；summarize 会返回最近一次头围。",
      ],
    },
  },
  {
    version: "v0.24.3",
    date: "2026-12-18",
    notes: {
      en: ["Entries in Recent can be edited, not only deleted: the amount, the kind, the time, a wake-up, a note."],
      "zh-CN": ["最近记录除了删除，也可以修改了：奶量、类型、时间、醒来时间、备注都能改。"],
    },
  },
  {
    version: "v0.24.2",
    date: "2026-12-18",
    notes: {
      en: ["Fell asleep and Woke up can be logged for an earlier time: now, 15 or 30 minutes ago, or any time you pick."],
      "zh-CN": ["“睡着了”和“醒了”可以补记时间：现在、15 或 30 分钟前，或者自己选一个时间。"],
    },
  },
  {
    version: "v0.24.1",
    date: "2026-12-17",
    notes: {
      en: [
        "Videos uploaded from an iPhone now get a cover. A video in the album that still has none gets one the first time someone plays it.",
        "Agents can set a video's cover with set_video_poster.",
      ],
      "zh-CN": [
        "从 iPhone 上传的视频现在也有封面了。相册里还没有封面的视频，有人第一次播放时会自动补上。",
        "agent 可以用 set_video_poster 设置视频封面。",
      ],
    },
  },
  {
    version: "v0.24.0",
    date: "2026-12-17",
    notes: {
      en: [
        "The family album takes videos too: pick photos and videos together on the album page (MP4, MOV or WebM, up to 500 MB each). Big videos upload in pieces and show their progress.",
        "Videos play right in the album, with a cover taken from their first moments and their length on the tile. A Videos filter shows only them.",
        "Every photo and video in the album now has a Download button.",
        "Agents see videos too: list_photos tells photos and videos apart and can list only videos, get_photo shows a video's cover, add_video adds a short video, and update_photo, delete_photo and undo_last work on videos as well.",
      ],
      "zh-CN": [
        "家庭相册支持视频了：在相册页可以同时选照片和视频（MP4、MOV 或 WebM，每个最大 500 MB），大视频会分段上传并显示进度。",
        "视频可以直接在相册里播放，封面取自视频开头，格子上显示时长；用「视频」筛选可以只看视频。",
        "相册里的每张照片和每段视频都有「下载」按钮。",
        "agent 也能看到视频：list_photos 会区分照片和视频，也可以只列视频；get_photo 显示视频封面；add_video 可以添加短视频；update_photo、delete_photo 和 undo_last 对视频同样有效。",
      ],
    },
  },
  {
    version: "v0.23.1",
    date: "2026-12-17",
    notes: {
      en: [
        "Agent Space is in Claude's plugin directory. The Agents page links to it.",
        "machine.littlelittlecloud.com is now called Machine Space.",
        "The front pages of Agent Space, Baby Log and Machine Space have a list of common questions and link to each other.",
      ],
      "zh-CN": [
        "Agent Space 已上架 Claude 插件目录，Agent 页面有它的链接。",
        "machine.littlelittlecloud.com 现在叫 Machine Space。",
        "Agent Space、宝宝日志和 Machine Space 的首页加上了常见问题，并互相链接。",
      ],
    },
  },
  {
    version: "v0.23.0",
    date: "2026-12-17",
    notes: {
      en: [
        "Baby logs move to their own site, feed.littlelittlecloud.com, and shared computers to machine.littlelittlecloud.com. Your spaces, records, photos and members come along; old links to them redirect to the new address.",
        "Sign in again on the new site, turn notifications on again there, and reconnect your agent: its address is the new site's /mcp. Shared computers need to be paired again from machine.littlelittlecloud.com.",
        "Ledgers are no longer offered. Existing ledgers and their entries have been deleted.",
        "agentspace.littlelittlecloud.com is now for App spaces only.",
      ],
      "zh-CN": [
        "宝宝日志搬到了独立站点 feed.littlelittlecloud.com，共享电脑搬到了 machine.littlelittlecloud.com。你的空间、记录、照片和成员都一起迁过去了，旧链接会自动跳转到新地址。",
        "请在新站点重新登录、重新开启通知，并在那里重新连接你的 agent：地址是新站点的 /mcp。共享电脑需要在 machine.littlelittlecloud.com 重新配对。",
        "不再提供账本。已有的账本及其记录已被删除。",
        "agentspace.littlelittlecloud.com 现在只用于 App 空间。",
      ],
    },
  },
  {
    version: "v0.22.0",
    date: "2026-12-17",
    notes: {
      en: [
        "The general Agent Space connection (the address ending in /mcp) now works with App spaces only. Baby logs, ledgers and shared computers are no longer reached through it.",
        "If your agent uses a baby log, ledger or shared computer through that general connection, add the space's own address as a connector instead: it is on the Agents page and on the space's page, and ends in /mcp/spaces/ followed by the space's id. Nothing in the space changes, and connections that already use a space's own address keep working as before.",
        "An agent on the general connection that asks for one of those spaces is now told its address, so it can tell you what to add.",
      ],
      "zh-CN": [
        "Agent Space 的通用连接（以 /mcp 结尾的地址）现在只支持 App 空间，不再能通过它使用宝宝日志、账本和共享电脑。",
        "如果你的 agent 是通过通用连接使用宝宝日志、账本或共享电脑的，请改为把该空间自己的地址添加为连接器：地址在「Agents」页和空间页面上，以 /mcp/spaces/ 加空间 id 结尾。空间里的数据不受影响，已经使用空间自己地址的连接也照常可用。",
        "通用连接上的 agent 如果要用这些空间，现在会收到该空间的地址，可以告诉你该添加什么。",
      ],
    },
  },
  {
    version: "v0.21.0",
    date: "2026-12-17",
    notes: {
      en: [
        "Agent Space is now a Claude plugin. In Claude Code, run `claude plugin marketplace add LittleLittleCloud/agent-space`, then `claude plugin install agent-space@agent-space`, and sign in once.",
        "A privacy policy, linked at the bottom of every page: what the service stores, who can see it, how long it is kept, and how to get a copy or have it deleted.",
        "A new home page: what App Space does in one line, the steps from describing an app to sharing it, and example apps to start from.",
        "A new Agents page with your MCP addresses and the agents you have connected.",
        "Creating a space is simpler: pick a type, and find time zone and language under More. An empty app shows its MCP address and a ready-to-send prompt for your agent.",
        "Members and settings are easier to read, and pages use the full width of a desktop screen.",
      ],
      "zh-CN": [
        "Agent Space 现在是 Claude 插件。在 Claude Code 里运行 `claude plugin marketplace add LittleLittleCloud/agent-space`，再运行 `claude plugin install agent-space@agent-space`，登录一次即可。",
        "新增隐私政策，每个页面底部都有链接：说明服务存储什么、谁能看到、保存多久，以及如何获取副本或删除数据。",
        "全新首页：一句话说明 App Space 能做什么，从描述应用到分享的步骤，以及可以直接上手的示例应用。",
        "新增「Agents」页，列出你的 MCP 地址和已连接的 agent。",
        "创建空间更简单：选好类型即可，时区和语言收在「更多」里。空应用会显示它的 MCP 地址和一段可以直接发给 agent 的提示。",
        "成员和设置页更清晰，页面在电脑上会占满屏幕宽度。",
      ],
    },
  },
  {
    version: "v0.20.1",
    date: "2026-12-15",
    notes: {
      en: [
        "Apps no longer stop after 5000 runs a day. As long as the owner has credit left, an app keeps running.",
        "When the owner's credit is used up, the app pauses: its actions and scheduled runs wait, and agents and the page are told why. It runs again as soon as the owner has more credit. Your remaining credit is on the Usage page.",
      ],
      "zh-CN": [
        "应用不再有每天 5000 次的运行上限。只要所有者还有余额，应用就一直能运行。",
        "所有者的余额用完后，应用会暂停：操作和定时任务都不再运行，agent 和页面会收到说明。有了新的余额后会马上恢复。剩余多少可以在「用量」页查看。",
      ],
    },
  },
  {
    version: "v0.20.0",
    date: "2026-12-15",
    notes: {
      en: [
        "This month's bill on the Usage page: what the spaces you own used, priced item by item (code runs, run time, app active days, app values written, image processing, storage). The prices are a draft and nothing is charged yet.",
        "Every account has a one-time starter credit of $2, which pays for usage first. The bill shows how much of it is left.",
        "Look at the usage of one space at a time with the chips at the top of the Usage page. The bill also lists what each of your spaces cost this month.",
        "When an agent writes an app page that checks for changes on a timer, it is now told to use app.onChange instead, which costs no runs.",
      ],
      "zh-CN": [
        "「用量」页新增本月账单：列出你拥有的空间用了多少，按项目计价（代码运行次数、运行时长、应用活跃天数、应用数据写入、图片处理、存储）。价格还是草案，现在不会收费。",
        "每个账号都有一次性的 $2 新用户赠金，用量先从赠金里扣。账单上会显示赠金还剩多少。",
        "可以用「用量」页顶部的按钮单独查看某个空间的用量。账单里也会列出每个空间本月花了多少。",
        "agent 写应用页面时，如果用定时器反复查询变化，现在会收到提醒，让它改用 app.onChange，这样不占用运行次数。",
      ],
    },
  },
  {
    version: "v0.19.1",
    date: "2026-12-14",
    notes: {
      en: [
        "Each app can now run 5000 times a day instead of 2000. Action calls and publishes both count; the count restarts at 00:00 UTC.",
      ],
      "zh-CN": [
        "每个应用每天可运行的次数从 2000 次提高到 5000 次。调用操作和发布都计入次数，每天 00:00 UTC 重新计数。",
      ],
    },
  },
  {
    version: "v0.19.0",
    date: "2026-12-14",
    notes: {
      en: [
        "App pages update within about a second when anyone changes the app's data, instead of up to 30 seconds later. Someone watching a game, for example, sees each move as it is made.",
        "Apps whose page already listens for changes need no edit. If a page checks for changes on a timer, ask your agent to switch it to app.onChange: each action it calls that way counts towards the app's daily limit.",
      ],
      "zh-CN": [
        "任何人改动应用的数据后，打开着的应用页面约 1 秒内就会更新，不用再等最多 30 秒。比如观战时，对方一走棋就能看到。",
        "页面已经在监听变化的应用不需要修改。如果页面是定时查询变化的，可以让 agent 改用 app.onChange：定时调用的每次操作都会占用应用每天的运行次数。",
      ],
    },
  },
  {
    version: "v0.18.0",
    date: "2026-12-13",
    notes: {
      en: [
        "An app can have its own icon, shown next to its name in the list of spaces and the menus. The owner and admins choose an image on the Family & settings page, or ask their agent to set one.",
        "Agents connected before this release may need to reconnect once to set icons.",
      ],
      "zh-CN": [
        "应用可以有自己的图标了，显示在空间列表和菜单里应用名称的旁边。所有者和管理员可以在「家人与设置」页选择图片，也可以让 agent 来设置。",
        "之前已连接的 agent 可能需要重新连接一次，才能设置图标。",
      ],
    },
  },
  {
    version: "v0.17.1",
    date: "2026-12-13",
    notes: {
      en: [
        "Switches and tab bars always fit the screen on phones. Long labels no longer overlap, wrap or push the last tab out of view; one that still does not fit is shortened with \"…\". Apps that use the platform style get this without any change.",
      ],
      "zh-CN": [
        "手机上的切换条和标签栏现在总能放进屏幕。长标签不会再叠在一起、折行或把最后一个标签挤出屏幕，实在放不下时用「…」缩短。使用平台样式的应用会自动生效，不用修改。",
      ],
    },
  },
  {
    version: "v0.17.0",
    date: "2026-12-13",
    notes: {
      en: [
        "An app's page can now look like the rest of Agent Space: the same colors, cards, lists, buttons and dark mode. Apps you already have keep their look until the owner's agent updates the page; just ask it to use the platform style.",
        "The owner can look at a new version of an app's page before anyone else does. The agent saves a draft and gives you a link; press Publish there when you are happy with it. Buttons in a draft change real data.",
        "Opening a link to a space while signed out now takes you to exactly that link after you sign in.",
        "Agents connected before this release may need to reconnect once to use drafts.",
      ],
      "zh-CN": [
        "应用的页面现在可以和 Agent Space 的其他页面保持同样的外观：同样的颜色、卡片、列表、按钮和深色模式。已有的应用外观不变，让所有者的 agent 把页面改用平台样式就行。",
        "应用页面的新版本，所有者可以先看再发布。agent 会存一份草稿并给你链接，满意后点「发布」，其他人才会看到。注意：草稿里的按钮会改动真实数据。",
        "没登录时打开空间里的链接，登录后会准确回到那个链接。",
        "之前已连接的 agent 可能需要重新连接一次，才能使用草稿。",
      ],
    },
  },
  {
    version: "v0.16.0",
    date: "2026-12-13",
    notes: {
      en: [
        "Apps can store files: photos (up to 20 MB), audio and PDFs (up to 10 MB). Members add and view them on the app's page, and agents can upload and look at them too.",
        "Apps can do things on their own: every day at a set time, or every so many minutes (15 or more), even when nobody has the page open. They can send members a notification, for example a summary every evening. You can turn these off in the space's notification settings.",
        "An app's Actions page shows when each scheduled action runs next, when it last ran and why it failed. One that fails 5 times in a row is paused and members are told. The Usage page counts scheduled runs separately.",
        "To use this in an app you already have, ask the owner's agent to add it. Agents connected before this release may need to reconnect first.",
      ],
      "zh-CN": [
        "应用可以保存文件了：照片（最大 20 MB）、音频和 PDF（最大 10 MB）。成员可以在应用页面上添加和查看，agent 也能上传和查看。",
        "应用可以定时自动运行：每天固定时间，或每隔一段时间（最短 15 分钟），没人打开页面也会运行。它还可以给成员发通知，比如每晚发一条汇总。不想收到的话，可以在空间的通知设置里关掉。",
        "应用的「操作」页会显示每个定时操作下次和上次运行的时间，以及失败原因。连续失败 5 次会自动暂停并通知成员。「用量」页单独统计定时运行的次数。",
        "已有的应用想用上这些功能，让所有者的 agent 加上就行。之前已连接的 agent 可能需要先重新连接一次。",
      ],
    },
  },
  {
    version: "v0.15.0",
    date: "2026-12-13",
    notes: {
      en: [
        "Your agent can now create spaces. Connected to the address for all your spaces, just ask: \"make a lunch vote app\" or \"start a ledger for our family\". It works for every space type, and the agent can use the new space right away. Reconnect your agent once to get this. Agents you already allowed to use all your spaces can create spaces too.",
      ],
      "zh-CN": [
        "现在可以让 agent 新建空间了。用「所有空间」的地址连接后，直接说「做一个午饭投票应用」或「给我们家建一个账本」就行。所有空间类型都支持，建好后 agent 马上就能使用。已连接的 agent 需要重新连接一次才能看到这个功能；之前授权过「所有空间」的 agent 也可以新建空间。",
      ],
    },
  },
  {
    version: "v0.14.0",
    date: "2026-12-13",
    notes: {
      en: [
        "New space type: App. Ask your agent to build a small app for your group, such as a lunch vote or a stock screener. It gets its own page, shared data, and actions that members can use on the page or through their own agents. The owner's agent writes the app; the space's roles decide who may run each action.",
        "Apps can fetch data from the internet, but only from the sites each action lists. Daily limits apply to runs, outside requests and saved changes.",
        "New Usage page next to your spaces: app runs, outside requests, activity and stored files for the spaces you are in, over the last 30 days. On phones, the home pages now have tabs at the bottom.",
        "Space pages no longer check for updates while their tab is in the background. They catch up as soon as you return.",
      ],
      "zh-CN": [
        "新的空间类型：应用。让你的 agent 给大家做一个小应用，比如午饭投票或选股助手。它有自己的页面、共享的数据，以及成员可以在页面上或通过各自的 agent 使用的操作。应用由所有者的 agent 编写，谁能执行哪个操作由空间里的角色决定。",
        "应用可以从互联网获取数据，但只能访问每个操作列出的网站。每天的运行次数、对外请求数和数据修改量都有上限。",
        "首页新增「用量」页：显示你所在空间最近 30 天的应用运行、对外请求和动态，以及存储的文件。手机上，首页底部现在有标签栏。",
        "空间页面切到后台后不再检查更新，切回来时会立刻刷新。",
      ],
    },
  },
  {
    version: "v0.13.2",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: the computers' cards are much more compact. Settings are a row of small labels with the ones that are on highlighted, the status sits next to the name, and Remove is an icon in the corner.",
      ],
      "zh-CN": [
        "共享电脑：电脑卡片紧凑了很多。设置变成一排小标签，打开的会高亮；在线状态放到名字旁边，「移除」变成右上角的图标。",
      ],
    },
  },
  {
    version: "v0.13.1",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: each computer's card shows whether computer use and browser use are on, and status lists them for every computer. They were missing before, even while turned on.",
        "msc on Windows now finds programs installed after you logged in (such as ego lite), for msc allow browser and for the space's commands, without signing out.",
      ],
      "zh-CN": [
        "共享电脑：每台电脑的卡片会显示电脑操作和浏览器操作是否打开，status 也会列出每台电脑的情况。之前即使已经打开也不会显示。",
        "Windows 上的 msc 现在能找到登录之后才安装的程序（比如 ego lite），msc allow browser 和空间里运行的命令都能用上，不用重新登录。",
      ],
    },
  },
  {
    version: "v0.13.0",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: a computer's settings are now chosen only at that computer, and the space page shows them. Use msc set network on|off and msc set gpu on|off, or msc's own screen. msc allow shell now also decides where commands run: directly on the computer when it is on, in the container when it is off. Update msc to change settings; older versions keep the settings they have. If you ran msc allow shell on a computer before, commands there now run directly; run msc deny shell to keep the container.",
        "msc now runs only one copy per computer. A second copy started from another session (SSH, say) no longer makes the two keep replacing each other's connection. On Windows, msc restart only stops msc itself.",
      ],
      "zh-CN": [
        "共享电脑：电脑的设置现在只能在那台电脑上修改，空间页面只显示。用 msc set network on|off、msc set gpu on|off，或 msc 自己的界面修改。msc allow shell 现在也决定命令在哪里运行：打开时直接在电脑上运行，关闭时在容器里运行。要修改设置，请先升级 msc；旧版本会保持现有设置。如果之前在某台电脑上运行过 msc allow shell，那里的命令现在会直接在电脑上运行；想继续用容器，请运行 msc deny shell。",
        "每台电脑现在只会运行一个 msc。从别的会话（比如 SSH）再启动一个，不会再出现两个 msc 互相顶掉连接的情况。在 Windows 上，msc restart 只会停止 msc 自己。",
      ],
    },
  },
  {
    version: "v0.12.1",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: msc's pairing screen no longer requires Docker, like msc pair. Without Docker it pairs and installs the service, then says how to run commands directly instead.",
      ],
      "zh-CN": [
        "共享电脑：和 msc pair 一样，msc 界面里的配对也不再需要 Docker。没有 Docker 时会照常配对并安装服务，然后说明如何改为直接运行命令。",
      ],
    },
  },
  {
    version: "v0.12.0",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: Run commands directly now works on Windows too. Commands run with PowerShell 7 (pwsh) instead of bash, and stopping a job ends everything it started. Install PowerShell 7 first, then run msc allow shell at the computer and turn on Run commands directly for it on the space page.",
      ],
      "zh-CN": [
        "共享电脑：Windows 上现在也可以直接运行命令。命令用 PowerShell 7（pwsh）而不是 bash 运行，停止任务时会结束它启动的所有进程。先安装 PowerShell 7，再在那台电脑上运行 msc allow shell，并在空间页面为它打开「直接运行命令」。",
      ],
    },
  },
  {
    version: "v0.11.0",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: run commands directly on a VM or a dedicated computer. Turn on Run commands directly for a computer on the space page, and the person at that computer runs msc allow shell; commands then run on the computer itself, with no container. This lets a macOS virtual machine be added as its own computer for commands, computer use and browser use, away from your own desktop.",
        "msc no longer needs Docker to be added to a space. msc doctor run in a terminal now checks computer use permissions the way the background service has them.",
      ],
      "zh-CN": [
        "共享电脑：可以在虚拟机或专用电脑上直接运行命令。在空间页面为这台电脑打开「直接运行命令」，再由电脑前的人运行 msc allow shell，命令就会直接在这台电脑上运行，不再使用容器。这样可以把一台 macOS 虚拟机作为单独的电脑加入空间，用来运行命令、电脑操作和浏览器操作，不碰你自己的桌面。",
        "msc 加入空间不再需要 Docker。在终端里运行 msc doctor 时，电脑操作的权限会按后台服务的实际情况检查。",
      ],
    },
  },
  {
    version: "v0.10.0",
    date: "2026-12-12",
    notes: {
      en: [
        "Shared computer: computer use and browser use. With them, admins' agents can see the computer's screen and use its mouse and keyboard, or browse in ego lite with the computer's own logins. Both are off until the person at the computer turns them on there, with msc allow computer or msc allow browser (optionally for a few minutes), and can never be turned on from the space. msc deny turns them off, and msc's screen shows when they were used, with a Stop button.",
        "Computer use runs cua's computer-server, which msc installs. On macOS, allow msc under Screen Recording and Accessibility; msc doctor checks both, and the new msc test computer checks everything with one screenshot. Browser use needs ego lite installed.",
        "With the GPU setting on, a computer whose Docker can't use a GPU (every Mac, or Linux without the NVIDIA Container Toolkit) now starts its work container without the GPU instead of failing. status says why, and msc doctor says what to do.",
      ],
      "zh-CN": [
        "共享电脑：新增电脑操作和浏览器操作。开启后，管理员的 agent 可以看到这台电脑的屏幕并使用鼠标和键盘，或用这台电脑自己的登录状态在 ego lite 里浏览网页。两者默认关闭，只能由电脑前的人在电脑上用 msc allow computer 或 msc allow browser 开启（可以只开几分钟），空间里永远无法开启。msc deny 可以关闭；msc 的界面会显示最近是否被使用，并提供停止按钮。",
        "电脑操作使用 msc 安装的 cua computer-server。在 macOS 上需要在“屏幕录制”和“辅助功能”里允许 msc；msc doctor 会检查这两项，新的 msc test computer 会用一张截图检查整个流程。浏览器操作需要先安装 ego lite。",
        "开启 GPU 设置后，如果电脑上的 Docker 无法使用 GPU（所有 Mac，或没有 NVIDIA Container Toolkit 的 Linux），工作容器现在会不带 GPU 启动，而不是启动失败。status 会说明原因，msc doctor 会说明怎么处理。",
      ],
    },
  },
  {
    version: "v0.9.2",
    date: "2026-12-11",
    notes: {
      en: [
        "Shared computer: admins can now manage computers just like the owner. They can add a computer (with a code from the space page, or by entering the code msc shows), make a new pairing code, turn network access and the GPU on or off, remove a computer, and restart, shut down, sleep or lock it with the power tool.",
      ],
      "zh-CN": [
        "共享电脑：管理员现在可以像 owner 一样管理电脑：添加电脑（用空间页面的配对码，或填入 msc 显示的配对码）、生成新配对码、开关联网和 GPU、移除电脑，并用 power 工具重启、关机、睡眠或锁屏。",
      ],
    },
  },
  {
    version: "v0.9.1",
    date: "2026-12-11",
    notes: {
      en: [
        "Shared computer: the Copy buttons next to the install commands on the space page now copy the whole command (they copied only the word unix or windows). The commands are shown in full instead of being cut off, and one click selects all of a command.",
      ],
      "zh-CN": [
        "共享电脑：空间页面安装命令旁的「复制」按钮现在会复制完整命令（之前只复制了 unix 或 windows 一个词）。命令完整显示，不再被截断，点一下即可全选。",
      ],
    },
  },
  {
    version: "v0.9.0",
    date: "2026-12-11",
    notes: {
      en: [
        "Shared computer: the connector is now one small program, msc, for macOS, Windows and Linux, with nothing else to install but Docker (Node.js is no longer needed). The space page shows a one-line install command for macOS/Linux and for Windows, plus direct downloads.",
        "Already connected with the old npx command? It keeps working. To switch, run the install command from the space page once: the computer stays paired and keeps its shared folders, work container and job history.",
        "Pair from the computer: run msc pair --server <address> and it shows a code; enter it on the space page under Add a computer. Pairing with a code from the web page works as before.",
        "Run msc without anything after it for a terminal app you can use with the mouse: the computer's status, pairing, shared folders, checks and the connector log.",
        "When something is wrong, msc doctor on the computer, and the new diagnose tool for agents, check Docker, the work container, network and GPU, disk space and the connection to the space, and say what to do about each problem. diagnose also answers for offline computers, with what the space last knew.",
        "Updates: when a newer msc matches the site, the terminal app, msc doctor and the space page say so, and msc update installs it and restarts the connector. It never updates on its own.",
        "Pairing attempts are rate limited to stop guessing and floods; the connector waits and tries again by itself. New agent tool: diagnose.",
      ],
      "zh-CN": [
        "共享电脑：connector 变成了一个小程序 msc，支持 macOS、Windows 和 Linux，除了 Docker 什么都不用装（不再需要 Node.js）。空间页面提供 macOS/Linux 和 Windows 的一行安装命令，也可以直接下载。",
        "已经用旧的 npx 命令连上的电脑照常可用。要切换到新版，在空间页面复制安装命令运行一次即可：电脑保持配对，共享文件夹、工作容器和任务记录都会保留。",
        "从电脑端配对：运行 msc pair --server <网址>，它会显示一个配对码，在空间页面「添加电脑」里填入即可。用网页生成的配对码配对的方式不变。",
        "直接运行 msc 会打开一个能用鼠标操作的终端界面：这台电脑的状态、配对、共享文件夹、检查和 connector 日志。",
        "出问题时，在电脑上运行 msc doctor，或让 agent 用新的 diagnose 工具：它们会检查 Docker、工作容器、网络和 GPU、磁盘空间以及和空间的连接，并逐项说明怎么处理。电脑离线时 diagnose 也能回答，给出空间最后掌握的情况。",
        "更新：网站有更新的 msc 时，终端界面、msc doctor 和空间页面都会提示，运行 msc update 即可安装并重启 connector。它不会自己偷偷更新。",
        "配对尝试有频率限制，防止猜码和刷请求；被限制时 connector 会自动等待后重试。新增 agent 工具：diagnose。",
      ],
    },
  },
  {
    version: "v0.8.1",
    date: "2026-12-08",
    notes: {
      en: [
        "Shared computer: pairing a Windows computer no longer fails while building the work container (\"set: Illegal option\"). If it failed for you, run the pairing command again with a new code from the space page.",
        "One work container image for every computer. With the GPU setting on, the computer's NVIDIA GPU is passed into the container; PyTorch is no longer preinstalled, so install it inside the container when you need it. The image now builds on networks that block Python package downloads.",
        "The container's /tmp grows from 2 GB to 8 GB, enough for large installs such as PyTorch. If a settings change (network, GPU) can't be applied, status now says so instead of failing silently.",
      ],
      "zh-CN": [
        "共享电脑：修复在 Windows 电脑上配对时构建工作容器失败的问题（报错“set: Illegal option”）。如果你遇到过，在空间页面生成新的配对码，再运行一次配对命令即可。",
        "所有电脑改用同一个工作容器镜像。开启 GPU 设置后，电脑的 NVIDIA 显卡会直通给容器；不再预装 PyTorch，需要时在容器里自行安装。在屏蔽 Python 包下载的网络里，镜像现在也能构建成功。",
        "容器的 /tmp 从 2 GB 增加到 8 GB，足够安装 PyTorch 这类大包。联网、GPU 等设置改动应用失败时，status 会显示原因，不再静默失败。",
      ],
    },
  },
  {
    version: "v0.8.0",
    date: "2026-12-08",
    notes: {
      en: [
        "New space type: Shared computer. The owner adds a computer from the space page and runs the one-line pairing command on it (Docker and Node 22+ needed); a small connector installs itself, starts at login and keeps the computer connected. No ports to open: it connects out, so it works behind home or office routers.",
        "Members' agents run commands on it like over SSH, inside a sandboxed Linux container: read-only system, no admin rights, and only the computer's own folder (~/AgentSpace/<name>) visible. Git, Python, Node, ripgrep and build tools are preinstalled; computers with the GPU setting get a CUDA image with PyTorch.",
        "Long tasks keep running: a command that is still going after its wait turns into a background job, its output can be read as it grows, and everyone gets a notification when it ends. Every command shows in Activity with who ran it and from which agent.",
        "Share more folders: on the computer, agent-space-connector share <folder> makes an existing folder visible to commands at /shares/<name>, read-only unless --write. Only someone at the computer can share; drives, the home folder and credential folders are refused.",
        "The owner can restart, shut down, put to sleep or lock the computer from their agent, and turn network access and the GPU on or off per computer on the web page. New agent tools: status, exec, exec_output, exec_kill, power.",
      ],
      "zh-CN": [
        "新空间类型：共享电脑。owner 在空间页面添加电脑，在那台电脑上运行一行配对命令（需要 Docker 和 Node 22+）；一个小巧的 connector 会自动安装、开机登录后自启并保持在线。不用开端口：它主动向外连接，家里或公司的路由器后面也能用。",
        "成员的 agent 可以像 SSH 一样在这台电脑上执行命令，命令跑在加固的 Linux 容器里：系统只读、没有管理员权限，只能看到这台电脑的专属目录（~/AgentSpace/<名称>）。预装 git、Python、Node、ripgrep 和编译工具；开启 GPU 的电脑使用带 PyTorch 的 CUDA 镜像。",
        "长任务不会中断：等待时间到了还没跑完的命令会转为后台任务，输出可以随时接着读，结束时所有人都会收到通知。每条命令都记在动态里，能看到是谁、用哪个 agent 执行的。",
        "共享更多文件夹：在那台电脑上运行 agent-space-connector share <文件夹>，命令就能在 /shares/<名称> 看到这个已有的文件夹，默认只读，加 --write 可写。只有在电脑前的人能共享；整个磁盘、用户目录和放凭证的目录会被拒绝。",
        "owner 可以通过 agent 重启、关机、睡眠或锁屏这台电脑，并在网页上按电脑开关联网和 GPU。新增 agent 工具：status、exec、exec_output、exec_kill、power。",
      ],
    },
  },
  {
    version: "v0.7.0",
    date: "2026-12-05",
    notes: {
      en: [
        "New space type: Household ledger. Create one from New space, pick a main currency and invite the family. Everyone records through their own agent or the web app and sees the same books; who recorded what, and from which agent, is kept.",
        "Snap a receipt to your agent: it reads the store, day, total and items, records one expense split by category (groceries, household…) with the photo attached, and repeats it back. Sending the same receipt twice is caught.",
        "Double-entry underneath: accounts for cash, cards, WeChat Pay and Alipay, credit cards and categories, with balances and net worth that always add up. Expenses, income and transfers are one tap in the web app; several currencies are supported.",
        "Pages: Home (this month's spending against last month, top categories, latest entries with receipt thumbnails), Transactions (by month and day, search, edit, attach), Accounts and Reports (spending by category, 12-month income and spending, net worth).",
        "More: import WeChat Pay and Alipay statements (duplicates skipped, undoable), attach invoice PDFs, merge two accounts, monthly budgets per category with alerts at 80% and 100%, recurring bills with a reminder and one-tap recording, reconciling an account against the bank app, and exporting to CSV or Beancount.",
        "A daily summary of the day's spending at 21:00 (admins can turn it off or push each big purchase instead). New agent tools: add_transaction, update_transaction, delete_transaction, undo_last, list_transactions, get_transaction, list_accounts, create_account, update_account, merge_accounts, get_balances, add_attachment, remove_attachment, get_attachment, get_upload_page, set_ledger_settings, report, import_transactions, set_budget, get_budgets, add_recurring, update_recurring, list_recurring, record_recurring, assert_balance, list_assertions, export_ledger.",
      ],
      "zh-CN": [
        "新空间类型：记账本。在「新建空间」里选择记账本和本位币，邀请家人加入。每个人通过自己的 agent 或网页记账，大家看到同一本账；谁记的、用哪个 agent 记的都有记录。",
        "把小票拍给 agent：它读出商户、日期、金额和明细，按分类（食品、日用……）记成一笔支出并附上原图，再复述给你确认。同一张小票发两次会被发现。",
        "底层是复式记账：现金、银行卡、微信、支付宝、信用卡和各个分类都是账户，余额和净资产始终对得上。网页上支出、收入、转账一键记录，支持多币种。",
        "页面：首页（本月支出与上月同期对比、支出前 5 类、带小票缩略图的最近记录）、流水（按月按天、搜索、修改、加附件）、账户、报表（支出分类、近 12 个月收支、净资产走势）。",
        "还有：导入微信支付、支付宝账单（自动跳过重复，可撤销）、附 PDF 发票、合并账户、按分类设月度预算（用到 80% 和 100% 时提醒）、定期账单（到期前提醒、一键记账）、和银行 App 对账、导出 CSV 或 Beancount。",
        "每天 21:00 推送当天的支出汇总（管理员可以关闭，或改为大额即时推送）。新增 agent 工具：add_transaction、update_transaction、delete_transaction、undo_last、list_transactions、get_transaction、list_accounts、create_account、update_account、merge_accounts、get_balances、add_attachment、remove_attachment、get_attachment、get_upload_page、set_ledger_settings、report、import_transactions、set_budget、get_budgets、add_recurring、update_recurring、list_recurring、record_recurring、assert_balance、list_assertions、export_ledger。",
      ],
    },
  },
  {
    version: "v0.6.0",
    date: "2026-12-01",
    notes: {
      en: [
        "Height log: record your baby's height from More → Height or by telling your agent (\"she is 60 cm\"). Trends shows a height chart and a Height column, including lengths already saved with a weigh-in. New agent tool: log_height; summarize reports the latest height.",
        "Time outdoors: record a walk or time in the sun and how long it lasted, from More → Outdoors or by telling your agent. Trends shows minutes outdoors per day; admins can hide it on the Family & settings page. New agent tools: log_outdoor and set_display_settings.",
      ],
      "zh-CN": [
        "身高记录：点「更多 → 身高」，或者告诉 agent「身高 60 厘米」。趋势页新增身高曲线和表格列，之前称体重时一起记的身长也会显示。新增 agent 工具 log_height；summarize 会返回最近一次身高。",
        "户外活动：可以记录散步、晒太阳的时间和时长，点「更多 → 户外活动」或者告诉 agent。趋势页显示每日户外时长，管理员可以在家庭与设置页关闭显示。新增 agent 工具 log_outdoor 和 set_display_settings。",
      ],
    },
  },
  {
    version: "v0.5.0",
    date: "2026-11-26",
    notes: {
      en: [
        "Family album: a new Album tab where everyone in the family can add photos of the baby, up to 20 at a time. Photos are grouped by the baby's age (first week, first month, 2 months…), show who added them, and open full size with swipe. The home page shows the latest photos. Location data is removed from every photo. You can edit the caption, time or first-time tag of your own photos (admins can edit anyone's), and delete with Undo.",
        "First times: tag a photo as the first smile, first roll or first steps. The matching to-do on the Growth page shows the photo and counts as done; with no photo yet, Add a photo takes you straight to the upload.",
        "When someone adds photos, the rest of the family gets a notification that opens the album, showing the first photo where the browser supports it.",
        "Agents can see the album too: list_photos finds photos, get_photo shows up to 4 as images, add_photo adds a small photo you send in chat, and get_upload_page gives you a link to pick photos on your phone. update_photo and delete_photo change them, undo_last reverts, and summarize mentions photos added this week.",
      ],
      "zh-CN": [
        "全家相册：新增「相册」页，家里每个人都可以添加宝宝的照片，一次最多 20 张。照片按宝宝的月龄分组（出生第一周、第一个月、2 个月……），显示是谁添加的，点开可以看大图、左右滑动。首页会显示最新照片。所有照片的位置信息都会被去掉。自己添加的照片可以修改说明、时间和「第一次」标签（管理员可以修改所有人的），删除后可以撤销。",
        "第一次：可以把照片标记为第一次笑、第一次翻身或第一次走路。「成长」页上对应的待办会显示这张照片并自动完成；还没有照片时，点「添加照片」直接去上传。",
        "有人添加照片时，其他家人会收到通知，点开就是相册；浏览器支持的话，通知里会显示第一张照片。",
        "agent 也能看相册：list_photos 查照片，get_photo 一次最多看 4 张，add_photo 添加你在对话里发的小图，get_upload_page 给你一个在手机上选照片的链接。update_photo 和 delete_photo 用来修改和删除，undo_last 可以撤销，summarize 会提到这周新加的照片。",
      ],
    },
  },
  {
    version: "v0.4.3",
    date: "2026-11-26",
    notes: {
      en: [
        "Trends: two new cards. Diaper changes per day shows wet (pee) and dirty (poop) side by side with each one's daily average; sleep per day shows hours slept. Averages leave out today, which isn't over yet.",
      ],
      "zh-CN": [
        "趋势页新增两张卡片：「每日换尿布」并排显示每天尿和便的次数及各自的日均值；「每日睡眠」显示每天睡了几小时。平均值不含还没过完的今天。",
      ],
    },
  },
  {
    version: "v0.4.2",
    date: "2026-11-25",
    notes: {
      en: [
        "Bath log: record when your baby had a bath, and optionally how long it took, from More → Bath or by telling your agent (\"gave her a bath, 10 minutes\"). The home page shows when the last bath was.",
        "New agent tool: log_bath. summarize now includes today's baths and the last bath; baths can be edited, deleted, undone and imported like other entries.",
      ],
      "zh-CN": [
        "洗澡记录：可以记录宝宝什么时候洗了澡、洗了多久（可选）。点「更多 → 洗澡」，或者告诉 agent「刚给宝宝洗了澡，10 分钟」。首页会显示上次洗澡的时间。",
        "新增 agent 工具：log_bath。summarize 会返回今天洗了几次澡和上次洗澡的时间；洗澡记录和其他记录一样可以修改、删除、撤销和导入。",
      ],
    },
  },
  {
    version: "v0.4.1",
    date: "2026-11-25",
    notes: {
      en: [
        "In the first month, the Growth page now shows your baby's age in days (\"4 days old\") instead of \"0 months\".",
        "Fixed singular wording: \"1 day old\", \"1 month old\" and \"next stage in 1 month\" instead of \"1 days\" and \"1 months\".",
      ],
      "zh-CN": [
        "满月前，「成长」页面按天显示宝宝年龄（如「出生 4 天」），不再显示「0 个月」。",
        "修正了单数用词：英文界面现在显示「1 day old」「1 month old」，不再是「1 days」「1 months」。",
      ],
    },
  },
  {
    version: "v0.4.0",
    date: "2026-11-24",
    notes: {
      en: [
        "Growth guide: a new Growth page shows what to expect and what to try at your baby's age, from 0 to 24 months: milestones, activities, good-to-know notes and when to ask the doctor. Every item shows its source (China's National Health Commission, CDC, AAP, WHO, or common practice); admins choose which sources to show. The content has been professionally reviewed.",
        "Babies born 3 or more weeks early follow corrected age once a due date is set in the birth details.",
        "Growth to-dos: daily, weekly and per-stage to-dos (skin-to-skin, tummy time, tracking cards, check-ups, milestone self-checks, first times) on the home page and the Growth page. Anyone in the family can tick them off, by tapping or by telling their agent; weigh-ins and solids tick themselves from the log.",
        "Reminders: pushes on each monthly birthday, every morning with the day's to-dos, in the afternoon for what is still open, a week before check-ups, and for milestone self-checks, warning signs (China NHC's list, a week after 3, 6, 8, 12, 18 and 24 months), weigh-ins, starting solids and safety. Each line shows its sources. Turn any kind off in Family & settings; quiet hours apply.",
        "Family to-dos: add your own, like a pediatrician visit next Wednesday at 10:30, with + Add a to-do or by telling your agent. They appear three days ahead, stay until someone ticks them off, can repeat daily or weekly, and are reminded the evening before and on the day.",
        "New agent tools: get_milestones, set_guide_settings, get_agenda, check_agenda_item, uncheck_agenda_item, add_agenda_item, update_agenda_item and delete_agenda_item; set_birth_info now takes a due date.",
      ],
      "zh-CN": [
        "成长指南：新增「成长」页面，按宝宝月龄（0–24 个月）显示里程碑、建议培养、注意事项和需要咨询医生的情况。每条内容都标注来源（国家卫健委、CDC、AAP、WHO 或常见做法），管理员可以选择显示哪些来源。内容已经过专业审阅。",
        "提前 3 周以上出生的宝宝，在出生信息里填写预产期后，按矫正月龄显示。",
        "成长待办：首页和「成长」页面显示每天、每周和这个阶段的待办（肌肤接触、趴趴、追视卡、体检、里程碑自查、记录第一次）。家人点一下或告诉自己的 agent 就能勾选；称体重和辅食会根据记录自动完成。",
        "提醒：每月满月日、每天早上的今日待办、下午的未完成提醒、体检前一周，以及里程碑自查、预警征象（卫健委，3、6、8、12、18、24 个月满后一周）、称重、添加辅食和安全提醒都会推送，每条都标注来源。可以在「家人与设置」里逐项关闭，免打扰时段同样生效。",
        "家人待办：可以自己添加待办，比如「下周三上午 10:30 带宝宝看儿医」，点「+ 添加待办」或告诉 agent 都行。提前三天出现，直到有人勾选才消失，可以每天或每周重复，前一天晚上和当天都会提醒。",
        "新增 agent 工具：get_milestones、set_guide_settings、get_agenda、check_agenda_item、uncheck_agenda_item、add_agenda_item、update_agenda_item、delete_agenda_item；set_birth_info 支持填写预产期。",
      ],
    },
  },
  {
    version: "v0.3.1",
    date: "2026-11-23",
    notes: {
      en: [
        "Fixed agent connections stopping after about an hour. Settings now lists only agents that finished connecting, so retries no longer leave look-alike entries that are easy to disconnect by mistake.",
        "Connecting an agent no longer fails with a server error when it sends an outdated or unknown address; it gets a clear error and can reconnect with the current URL (https://agentspace.littlelittlecloud.com/mcp).",
        "Agents connected to a single space can now use that space's URL throughout sign-in and token refresh.",
      ],
      "zh-CN": [
        "修复了 agent 连接约一小时后失效的问题。设置里现在只显示已完成连接的 agent，重试不会再留下难以分辨、容易误删的重复条目。",
        "agent 使用过时或未知的地址连接时，不再出现服务器错误，而是返回明确的错误，可改用当前地址（https://agentspace.littlelittlecloud.com/mcp）重新连接。",
        "只连接到单个空间的 agent，现在在登录和刷新令牌时都可以使用该空间的地址。",
      ],
    },
  },
  {
    version: "v0.3.0",
    date: "2026-11-23",
    notes: {
      en: [
        "The redesigned app, released as its own version. Phones get a top bar with a space switcher and bottom tabs; large screens get a sidebar. Dark mode follows your device.",
        "Each space now has four pages: Home, Trends, Activity, and Family & settings.",
        "Feeding home: time since the last feed with the usual gap, when the baby is likely hungry and which side to nurse next; a sleep card; quick-log tiles (bottle, diaper, weight and jaundice open a sheet where you can also pick the time); undo after every entry; today's timeline; recent entries grouped by day.",
        "Trends: weight against birth weight, bilirubin, feeds per day and a daily summary table.",
        "Family & settings brings members, invitations, connected agents, notifications and space settings together. Durations now show in your language.",
      ],
      "zh-CN": [
        "全新界面作为独立版本发布。手机上有顶部的空间切换和底部标签栏，大屏有侧边栏；深色模式跟随设备。",
        "每个空间分为四个页面：首页、趋势、动态、家人与设置。",
        "喂养首页：显示距上次喂奶多久、平均间隔、预计何时会饿和下次亲喂哪一侧；睡眠卡片；快速记录（瓶喂、尿布、体重、黄疸会弹出面板，可选时间）；每次记录后都能撤销；今天的时间轴；按天分组的最近记录。",
        "趋势：相对出生体重的体重曲线、黄疸曲线、每日喂奶次数和每日汇总表。",
        "“家人与设置”汇集成员、邀请、已连接的 agent、通知和空间设置。时长按你的语言显示。",
      ],
    },
  },
  {
    version: "v0.2.3",
    date: "2026-11-23",
    notes: {
      en: [
        "Fixed spaces with a time zone saved as an abbreviation like PST breaking on iPhone Safari. Such zones are now stored by their full name (e.g. America/Los_Angeles), and existing spaces are fixed automatically.",
        "When creating a space, pick the time zone from a list instead of typing it; your device's zone is preselected.",
      ],
      "zh-CN": [
        "修复了时区保存为 PST 等缩写的空间在 iPhone Safari 上出错的问题。这类时区现在会以完整名称保存（例如 America/Los_Angeles），已有的空间会自动修正。",
        "新建空间时改为从列表中选择时区，不用再手动输入；默认选中设备所在的时区。",
      ],
    },
  },
  {
    version: "v0.2.2",
    date: "2026-11-23",
    notes: {
      en: [
        "Sign in with a 6-digit code from your email instead of a link. Type it where you started signing in, which fixes connecting an agent app that opens sign-in in its own window.",
        "The email still has a one-click link, which now asks before signing in, so Safari and email scanners opening it early no longer break it.",
        "Clear messages for a wrong, expired or overused code, and redesigned sign-in and invitation emails.",
        "A redesigned app: a sidebar on large screens and bottom tabs on phones; a feeding home with time since the last feed, quick-log tiles and undo; trends charts for weight and jaundice; and a Family & settings page.",
      ],
      "zh-CN": [
        "登录改为输入邮件里的 6 位验证码，不再只能点链接。在哪里发起登录就在哪里输入，解决了 agent 应用在自带窗口里打开登录页、登录后接不回去的问题。",
        "邮件里仍有一键登录链接，现在打开后要先点“继续登录”，Safari 预加载或邮件安全扫描不会再让链接提前失效。",
        "验证码错误、过期或输错太多次都有明确提示；登录和邀请邮件重新设计。",
        "全新界面：大屏有侧边栏，手机上有底部标签栏；喂养首页显示距上次喂奶多久，可快速记录并撤销；趋势页有体重和黄疸图表；新增“家人与设置”页面。",
      ],
    },
  },
  {
    version: "v0.2.1",
    date: "2026-11-23",
    notes: {
      en: [
        "New address: agentspace.littlelittlecloud.com. Old feed.littlelittlecloud.com links keep working and forward here. Sign in once on the new address, re-enable notifications on each device, and update your agent's MCP URL to https://agentspace.littlelittlecloud.com/mcp.",
        "Sign-in emails now come from noreply@agentspace.littlelittlecloud.com.",
        "Every page shows the running version at the bottom, with a link to these release notes.",
      ],
      "zh-CN": [
        "新地址：agentspace.littlelittlecloud.com。旧的 feed.littlelittlecloud.com 链接仍可使用，会自动跳转过来。请在新地址重新登录一次，在每台设备上重新开启通知，并把 agent 的 MCP 地址改为 https://agentspace.littlelittlecloud.com/mcp。",
        "登录邮件改由 noreply@agentspace.littlelittlecloud.com 发出。",
        "每个页面底部都会显示当前版本，并附有更新说明的链接。",
      ],
    },
  },
  {
    version: "v0.2.0",
    date: "2026-11-23",
    notes: {
      en: [
        "Weight and growth: log weight (g / kg / lb / oz) with optional length and head circumference; store birth date, time and weight; the summary shows the change since birth weight.",
        "Jaundice: log bilirubin readings (mg/dL or μmol/L, skin meter or blood test); the summary shows the trend and the baby's age in hours.",
        "Diapers can record how much: small, normal or large, separately for pee and poop.",
        "Bulk import of past records from another app, with duplicate skipping, a dry run, and one-step undo.",
        "Chinese and English: switch the language at the top of any page; each space has its own language for activity and notifications.",
      ],
      "zh-CN": [
        "体重和生长：记录体重（g / kg / lb / oz），可同时记身长和头围；可保存出生日期、时间和体重，汇总里会显示相对出生体重的变化。",
        "黄疸：记录胆红素数值（mg/dL 或 μmol/L，经皮或血清），汇总里显示变化趋势和测量时的出生小时数。",
        "换尿布可以记录量：尿和便分别记少量、正常或大量。",
        "批量导入其他应用里的历史记录，自动跳过重复、支持试运行，一步即可撤销整次导入。",
        "中英文切换：每个页面顶部都能切换语言；每个空间有自己的语言，用于动态和通知。",
      ],
    },
  },
  {
    version: "v0.1.1",
    date: "2026-11-23",
    notes: {
      en: ["Behind the scenes: every change is now tested and previewed in its own pull request before release."],
      "zh-CN": ["幕后改进：每个改动在发布前都会先在单独的 PR 里测试和预览。"],
    },
  },
  {
    version: "v0.1.0",
    date: "2026-11-23",
    notes: {
      en: [
        "First release at feed.littlelittlecloud.com: a shared baby log for feeds, diapers and sleep that every family member's agent can read and write.",
        "Sign in with an email link; connect Claude, ChatGPT or any MCP agent; notifications on your phone's home-screen app.",
      ],
      "zh-CN": [
        "首个版本上线 feed.littlelittlecloud.com：记录喂奶、换尿布和睡眠的共享宝宝日志，每位家人的 agent 都能读写。",
        "用邮件链接登录；可连接 Claude、ChatGPT 或任何 MCP agent；添加到手机主屏幕后可收到通知。",
      ],
    },
  },
];
