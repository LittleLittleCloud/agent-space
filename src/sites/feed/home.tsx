import type { FC } from "hono/jsx";

import type { Locale } from "../../i18n";
import { Layout } from "../../ui";
import { Faq, type FaqItem } from "../faq";
import { PoweredBy } from "../powered-by";

const TEXT: Record<Locale, { title: string; description: string; heading: string; lead: string; cta: string; points: [string, string][]; faqTitle: string; faq: FaqItem[] }> = {
  en: {
    title: "Shared baby tracker for the whole family",
    heading: "One baby log for everyone who looks after the baby.",
    lead: "Feeds, diapers, sleep, growth and photos in one place. Log from the web or ask your agent, and the whole family sees it right away.",
    cta: "Sign in",
    points: [
      ["Log it any way", "Tap it in on your phone or tell your agent \"she drank 120 ml at 3\"."],
      ["A guide that keeps up", "Checkups, vaccines and daily reminders for the baby's age, from sources you choose."],
      ["The whole family", "Invite parents, grandparents and carers, each with their own role and notifications."],
    ],
    description: "A shared baby log for parents, grandparents and carers. Track feeds, diapers, sleep, growth and photos together, from the web or by talking to your AI agent.",
    faqTitle: "Frequently asked questions",
    faq: [
      ["What is Baby Log?", "A shared baby log for parents, grandparents and carers. Feeds, diapers, sleep, growth and photos go in one place, and everyone sees each entry right away."],
      ["Can I log by talking to an AI agent?", "Yes. Connect Claude, ChatGPT or another MCP client and say something like \"she drank 120 ml at 3\". The entry shows up for the whole family. You can also tap entries in on the web page."],
      ["How do I share it with my family?", "Invite them by email. Each person gets a role, such as admin, member or viewer, and picks their own notifications."],
      ["Does it remind me of checkups and vaccines?", "Yes. A guide follows the baby's age with checkups, vaccines and daily tips from the sources you choose, and you can set your own reminders with push notifications."],
      ["Can I keep baby photos in it?", "Yes. Add photos to the album. Only the people in your baby log can see them."],
      ["Do I need to install an app?", "No. It works in any browser. On a phone you can add it to your home screen and turn on notifications."],
      ["Who can see our baby's data?", "Only the people you invite. Baby Log is built on Agent Space, which is open source."],
    ],
  },
  "zh-CN": {
    title: "全家一起记录喂奶、睡眠和成长",
    heading: "照顾宝宝的人，共用一本宝宝日志。",
    lead: "喂奶、尿布、睡眠、生长和照片都记在一起。在网页上记，或者让 agent 帮你记，全家马上都能看到。",
    cta: "登录",
    points: [
      ["怎么方便怎么记", "在手机上点一下，或者告诉 agent「3 点喝了 120 毫升」。"],
      ["跟着月龄走的指南", "按宝宝月龄提醒体检、疫苗和每天的注意事项，来源由你选。"],
      ["全家一起", "邀请爸妈、长辈和保姆，各自有自己的角色和通知设置。"],
    ],
    description: "爸妈、长辈和保姆共用的宝宝日志。一起记录喂奶、尿布、睡眠、生长和照片，在网页上记，或者直接跟 AI agent 说。",
    faqTitle: "常见问题",
    faq: [
      ["宝宝日志是什么？", "爸妈、长辈和保姆共用的一本宝宝日志。喂奶、尿布、睡眠、生长和照片都记在一起，每条记录大家马上都能看到。"],
      ["能跟 AI agent 说话来记录吗？", "可以。连接 Claude、ChatGPT 或其他 MCP 客户端，说一句「3 点喝了 120 毫升」，全家就都能看到这条记录。也可以在网页上点一下记录。"],
      ["怎么和家人一起用？", "用邮箱邀请他们。每个人有自己的角色（管理员、成员或只读），也可以自己设置通知。"],
      ["会提醒体检和打疫苗吗？", "会。指南按宝宝月龄提醒体检、疫苗和每天的注意事项，来源由你选；你也可以自己设提醒，到时间推送通知。"],
      ["可以存宝宝照片吗？", "可以。照片放进相册，只有这本宝宝日志里的人能看到。"],
      ["需要安装 App 吗？", "不需要，用浏览器就能打开。在手机上可以添加到主屏幕，并开启通知。"],
      ["谁能看到宝宝的数据？", "只有你邀请的人。宝宝日志基于开源的 Agent Space 构建。"],
    ],
  },
};

/** feed.*'s front page for signed-out visitors. The rest of the site is Agent Space's shell. */
export const FeedHome: FC<{ locale: Locale }> = ({ locale }) => {
  const t = TEXT[locale];
  return (
    <Layout locale={locale} title={t.title} description={t.description} path="/">
      <section class="hero">
        <h1>{t.heading}</h1>
        <p class="muted" style="max-width:560px;margin:0 auto 20px">{t.lead}</p>
        <div><a class="btn lg" href="/login">{t.cta}</a></div>
      </section>
      <div class="steps">
        {t.points.map(([title, body]) => (
          <div class="step">
            {title}
            <small class="muted">{body}</small>
          </div>
        ))}
      </div>
      <Faq title={t.faqTitle} items={t.faq} />
      <PoweredBy />
    </Layout>
  );
};
