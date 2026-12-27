import type { FC } from "hono/jsx";

import type { Locale } from "../i18n";
import { Layout } from "../ui";
import { Faq, type FaqItem } from "./faq";
import { projectSite } from ".";

const REPO = "https://github.com/LittleLittleCloud/agent-space";

type Product = { name: string; body: string; href: string; icon: string };
type Text = {
  title: string;
  description: string;
  heading: string;
  lead: string;
  productsTitle: string;
  products: Product[];
  sharedTitle: string;
  shared: [string, string][];
  source: string;
  faqTitle: string;
  faq: FaqItem[];
};

const APP = { href: "https://appspace.littlelittlecloud.com", icon: "/icon.svg" };
const FEED = { href: "https://feed.littlelittlecloud.com", icon: "/feed/icon.svg" };
const MACHINE = { href: "https://machine.littlelittlecloud.com", icon: "/machine/icon.svg" };

const TEXT: Record<Locale, Text> = {
  en: {
    title: "Open-source shared spaces for people and their AI agents",
    description: "Agent Space is an open-source project for spaces that a family or team shares, each person through their own AI agent. App Space, Baby Log and Machine Space are built on it.",
    heading: "Shared spaces for people and their AI agents.",
    lead: "Agent Space is an open-source project. A space holds one set of data for a family or a team, and everyone uses it from the web or through the agent they already have.",
    productsTitle: "Built on Agent Space",
    products: [
      { name: "App Space", body: "Describe an app to your agent and use it together", ...APP },
      { name: "Baby Log", body: "One baby log for the whole family", ...FEED },
      { name: "Machine Space", body: "Lend your computers to your agents", ...MACHINE },
    ],
    sharedTitle: "What every space has",
    shared: [
      ["Your own agent", "Claude, ChatGPT and any other MCP client can connect."],
      ["Members and roles", "Invite people by email or link, and decide what each of them can do."],
      ["A record of changes", "The activity log shows who changed what, and through which agent."],
    ],
    source: "Source code on GitHub",
    faqTitle: "Frequently asked questions",
    faq: [
      ["What is Agent Space?", "An open-source project for spaces that several people share, each through their own AI agent. It handles sign-in, members, roles, the activity log, notifications and the connection to agents. The products add what a space is for."],
      ["Which product do I need?", "App Space to have your agent build an app that a group uses. Baby Log to keep track of a baby with your family. Machine Space to let your agents work on a computer you own."],
      ["Do the products share an account?", "You use the same email address everywhere, and sign in to each product on its own. Your spaces stay in the product you made them in."],
      ["Can I run it myself?", "Yes. The code is on GitHub under the MIT license and runs on Cloudflare Workers."],
    ],
  },
  "zh-CN": {
    title: "开源的共享空间，给大家和各自的 AI agent",
    description: "Agent Space 是一个开源项目：一家人或一个团队共用空间，每个人都能通过自己的 AI agent 使用。App Space、宝宝日志和 Machine Space 都基于它构建。",
    heading: "大家和各自的 AI agent，共用一个空间。",
    lead: "Agent Space 是一个开源项目。一个空间里是一家人或一个团队共用的一份数据，每个人都可以在网页上用，也可以通过自己的 agent 用。",
    productsTitle: "基于 Agent Space 的产品",
    products: [
      { name: "App Space", body: "跟 agent 描述一个应用，大家一起用", ...APP },
      { name: "宝宝日志", body: "全家共用一本宝宝日志", ...FEED },
      { name: "Machine Space", body: "把你的电脑借给 agent 用", ...MACHINE },
    ],
    sharedTitle: "每个空间都有",
    shared: [
      ["用自己的 agent", "Claude、ChatGPT 和其他 MCP 客户端都能连接。"],
      ["成员和角色", "用邮箱或链接邀请成员，决定每个人能做什么。"],
      ["改动记录", "活动记录里能看到谁通过哪个 agent 改了什么。"],
    ],
    source: "在 GitHub 上查看源代码",
    faqTitle: "常见问题",
    faq: [
      ["Agent Space 是什么？", "一个开源项目，让多个人通过各自的 AI agent 共用空间。登录、成员、角色、活动记录、通知和 agent 连接都由它提供，各个产品决定空间用来做什么。"],
      ["我该用哪个产品？", "想让 agent 写一个大家共用的应用，用 App Space；想和家人一起记录宝宝，用宝宝日志；想让 agent 在你自己的电脑上干活，用 Machine Space。"],
      ["这些产品共用账号吗？", "用同一个邮箱就行，但每个产品要分别登录。空间留在创建它的产品里。"],
      ["可以自己部署吗？", "可以。代码以 MIT 协议放在 GitHub 上，运行在 Cloudflare Workers 上。"],
    ],
  },
};

/** agentspace.*'s front page: what the project is, and the products built on it. */
export const ProjectHome: FC<{ locale: Locale }> = ({ locale }) => {
  const t = TEXT[locale];
  return (
    <Layout locale={locale} title={t.title} description={t.description} path="/" of={projectSite}>
      <section class="hero">
        <h1>{t.heading}</h1>
        <p class="muted" style="max-width:600px;margin:0">{t.lead}</p>
      </section>
      <section class="products" aria-labelledby="products-title">
        <h2 id="products-title">{t.productsTitle}</h2>
        <div class="products-list">
          {t.products.map((p) => (
            <a class="product" href={p.href}>
              <img src={p.icon} alt="" width={44} height={44} />
              <strong>{p.name}</strong>
              <span class="muted">{p.body}</span>
              <span class="small product-host">{new URL(p.href).host}</span>
            </a>
          ))}
        </div>
      </section>
      <section class="products">
        <h2>{t.sharedTitle}</h2>
        <div class="steps">
          {t.shared.map(([title, body]) => <div class="step">{title}<small class="muted">{body}</small></div>)}
        </div>
      </section>
      <p style="text-align:center;margin-top:28px"><a href={REPO}>{t.source}</a></p>
      <Faq title={t.faqTitle} items={t.faq} />
    </Layout>
  );
};
