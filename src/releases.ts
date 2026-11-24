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
