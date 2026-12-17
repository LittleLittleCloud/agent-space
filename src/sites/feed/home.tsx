import type { FC } from "hono/jsx";

import type { Locale } from "../../i18n";
import { Layout } from "../../ui";
import { PoweredBy } from "../powered-by";

const TEXT: Record<Locale, { title: string; heading: string; lead: string; cta: string; points: [string, string][] }> = {
  en: {
    title: "A shared baby log",
    heading: "One baby log for everyone who looks after the baby.",
    lead: "Feeds, diapers, sleep, growth and photos in one place. Log from the web or ask your agent, and the whole family sees it right away.",
    cta: "Sign in",
    points: [
      ["Log it any way", "Tap it in on your phone or tell your agent \"she drank 120 ml at 3\"."],
      ["A guide that keeps up", "Checkups, vaccines and daily reminders for the baby's age, from sources you choose."],
      ["The whole family", "Invite parents, grandparents and carers, each with their own role and notifications."],
    ],
  },
  "zh-CN": {
    title: "一起记录宝宝",
    heading: "照顾宝宝的人，共用一本宝宝日志。",
    lead: "喂奶、尿布、睡眠、生长和照片都记在一起。在网页上记，或者让 agent 帮你记，全家马上都能看到。",
    cta: "登录",
    points: [
      ["怎么方便怎么记", "在手机上点一下，或者告诉 agent「3 点喝了 120 毫升」。"],
      ["跟着月龄走的指南", "按宝宝月龄提醒体检、疫苗和每天的注意事项，来源由你选。"],
      ["全家一起", "邀请爸妈、长辈和保姆，各自有自己的角色和通知设置。"],
    ],
  },
};

/** feed.*'s front page for signed-out visitors. The rest of the site is Agent Space's shell. */
export const FeedHome: FC<{ locale: Locale }> = ({ locale }) => {
  const t = TEXT[locale];
  return (
    <Layout locale={locale} title={t.title}>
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
      <PoweredBy />
    </Layout>
  );
};
