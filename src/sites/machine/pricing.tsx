import type { FC } from "hono/jsx";

import type { SessionUser } from "../../auth";
import type { Locale } from "../../i18n";
import { FREE_MACHINE_LIMITS, PRO_LIMITS } from "../../platform/plans";
import { Layout } from "../../ui";
import { Faq, type FaqItem } from "../faq";
import { SoftwareData } from "./software-data";

const { machines, calls } = FREE_MACHINE_LIMITS;

const en = {
  title: "Pricing",
  description: `Machine Space is free for ${machines} computers and ${calls.toLocaleString("en")} commands a month. Pro has up to ${PRO_LIMITS.machines} computers, no monthly command limit and the remote desktop.`,
  updated: "Last updated: December 30, 2026",
  rows: [
    ["Computers", `${machines}`, `Up to ${PRO_LIMITS.machines}`],
    ["Commands a month", calls.toLocaleString("en"), "No fixed limit; they come out of the usage included each month"],
    ["Computer use and browser use", "Yes", "Yes"],
    ["Remote desktop", "No", "Yes"],
    ["Members and roles", "Yes", "Yes"],
    ["Price", "$0", "By the month or the year; shown on the Usage page before you pay"],
  ],
  cta: "Start for free",
  faqTitle: "Questions about the plans",
  faq: [
    ["What counts as a command?", "Anything an agent does on a computer, reading a running job's output included. The count starts again on the 1st of each month (UTC)."],
    ["What happens when the Free commands are used up?", "Your computers take no new commands until the 1st (UTC). Nothing is deleted and nothing is charged."],
    ["Which computers count?", "All computers in the spaces you own, together. In spaces that others own, computers count for the owner."],
    ["What if I go back to Free with more computers than it has?", "The others are paused, not deleted. You choose which ones work on the Usage page."],
  ] as FaqItem[],
};

const zh: typeof en = {
  title: "价格",
  description: `Machine Space 免费支持 ${machines} 台电脑、每月 ${calls} 条命令。Pro 最多 ${PRO_LIMITS.machines} 台电脑，命令不限次数，含远程桌面。`,
  updated: "更新日期：2026 年 12 月 30 日",
  rows: [
    ["电脑", `${machines} 台`, `最多 ${PRO_LIMITS.machines} 台`],
    ["每月命令数", `${calls}`, "不限次数，从每月包含的用量里扣"],
    ["Computer use 和 browser use", "有", "有"],
    ["远程桌面", "无", "有"],
    ["成员和角色", "有", "有"],
    ["价格", "$0", "按月或按年付费，付款前在用量页显示"],
  ],
  cta: "免费开始",
  faqTitle: "套餐常见问题",
  faq: [
    ["什么算一条命令？", "agent 在电脑上的每次操作都算，包括读取后台任务的输出。每月 1 日（UTC）重新计算。"],
    ["Free 的命令用完了怎么办？", "你的电脑到下月 1 日（UTC）前不再接受新命令。不会删除任何东西，也不会收费。"],
    ["哪些电脑计入数量？", "你拥有的所有空间里的电脑合计。别人拥有的空间里的电脑，算在空间所有者名下。"],
    ["转回 Free 后电脑超出数量怎么办？", "多出的电脑会暂停，不会删除。你可以在用量页选择哪些继续使用。"],
  ],
};

/** machine.*'s /pricing. The numbers come from the limits the site enforces (src/platform/plans.ts). */
export const PricingPage: FC<{ locale: Locale; user?: SessionUser | null }> = ({ locale, user = null }) => {
  const p = locale === "zh-CN" ? zh : en;
  return (
    <Layout locale={locale} title={p.title} description={p.description} path="/pricing" user={user}>
      <article class="m-article">
        <h1>{p.title}</h1>
        <p class="m-lead">{p.description}</p>
        <table class="m-plans">
          <thead><tr><td></td><th scope="col">Free</th><th scope="col">Pro</th></tr></thead>
          <tbody>
            {p.rows.map(([label, free, pro]) => <tr><th scope="row">{label}</th><td>{free}</td><td>{pro}</td></tr>)}
          </tbody>
        </table>
        <p style="margin:20px 0 32px"><a class="btn lg" href={user ? "/usage" : "/login"}>{p.cta}</a></p>
        <Faq title={p.faqTitle} items={p.faq} />
        <SoftwareData locale={locale} />
        <p class="small muted">{p.updated}</p>
      </article>
    </Layout>
  );
};
