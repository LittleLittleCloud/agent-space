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
