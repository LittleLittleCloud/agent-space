import type { Locale } from "./i18n";

/**
 * The privacy policy shown at /privacy. Keep it true to the code: when a change
 * stores something new, sends data somewhere new or changes retention, update
 * both languages here and bump UPDATED.
 */
export const PRIVACY_UPDATED = "2026-12-29";

type Section = { heading: string; paragraphs: string[] };

export const PRIVACY: Record<Locale, { title: string; description: string; updated: string; intro: string; sections: Section[] }> = {
  en: {
    title: "Privacy policy",
    description: "What App Space, Baby Log and Machine Space store about you, what it is used for, and how to delete it.",
    updated: `Last updated ${PRIVACY_UPDATED}`,
    intro:
      "Agent Space lets a family or a team share spaces through the web app and through the AI agents its members connect. This policy covers the products built on it, App Space (appspace.littlelittlecloud.com, shared apps built by talking), Baby Log (feed.littlelittlecloud.com) and Machine Space (machine.littlelittlecloud.com, shared computers), the introduction page at agentspace.littlelittlecloud.com, the products' MCP servers, the sign-in service they share, auth.littlelittlecloud.com, and the products' Claude plugins.",
    sections: [
      {
        heading: "What we store",
        paragraphs: [
          "Your account: your email address and name. You sign in with a one-time code sent to your email; there is no password. The shared sign-in service keeps a copy of your email address and name, so that one account works on all three sites.",
          "Sign-in sessions: the IP address and browser user agent of each signed-in session, to keep it secure.",
          "What you and your space's members put in a space: an app's code, page and data, its records (for example chores, votes, expenses, feeds), the photos, voice notes, PDFs and other files you upload, and for a shared computer the commands run and their output.",
          "Each shared computer: its name, operating system, the version of the connector on it, its settings, and the names of the folders shared from it. Screenshots and web pages that an agent looks at there pass through our server to the agent; we do not keep the screenshots.",
          "An activity log of every change: who made it, when, and from which connection (the web app or a named agent such as Claude).",
          "Agent connections: which agent client you authorized, the space it may use, and the access tokens it was issued. The shared sign-in service issues and keeps these tokens.",
          "Notifications: the push subscription of each device you turn notifications on for, and your notification and quiet-hours settings.",
          "Usage: the tool calls, app runs and resources each space uses, and the owner's credit, for limits and billing.",
          "If you pay: your plan, its dates and what you paid, and the customer number Stripe gives you. Your card details go to Stripe only; we never see them.",
        ],
      },
      {
        heading: "How we use it",
        paragraphs: [
          "Only to run the service: to show your spaces to you and their members, answer your agents' tool calls, send sign-in emails, emails when your plan is running out, and the notifications you asked for, enforce roles and limits, and keep the service secure. We do not sell your data, show ads, or use your data to train AI models. We use no analytics or tracking cookies.",
        ],
      },
      {
        heading: "Who can see it",
        paragraphs: [
          "A space's data is visible only to its members, within their roles (owner, admin, member, viewer), and to the agents they connect. Files are served only to members.",
          "When you connect an agent such as Claude or ChatGPT, that agent receives the results of the tools it calls, and its provider handles them under its own privacy policy.",
          "The service runs on Cloudflare (Workers, D1, R2, KV, Queues, Images, Email), which processes data on our behalf. Push notifications pass through your browser's push service (for example Apple, Google or Mozilla).",
          "Payments are handled by Stripe, on its own pages. It is the seller, under its name Link: it gets your email address from us and your name, billing address and payment details from you, and keeps them under its own privacy policy.",
          "An app's actions can send data to the web hosts the app lists, and only to those; members can see which hosts an app uses.",
          "We disclose data only if the law requires it.",
        ],
      },
      {
        heading: "Photos",
        paragraphs: ["Location (GPS) and camera metadata are removed from the images the service stores and shows."],
      },
      {
        heading: "How long we keep it",
        paragraphs: [
          "Records stay until a member deletes them. Deleted entries and files can be restored with undo for 30 days, then the files are removed. When an owner deletes a space, its records and files are purged. Expired sign-in codes and sessions stop working and are cleaned up.",
        ],
      },
      {
        heading: "Your choices",
        paragraphs: [
          "You can delete entries and spaces you own, leave a space, revoke an agent's connection, and turn notifications off at any time.",
          "To get a copy of your data, correct it, or delete your account and everything it owns, email support@littlelittlecloud.com from the address you sign in with.",
        ],
      },
      {
        heading: "Children",
        paragraphs: [
          "Accounts are for adults. A baby log holds information about a child that the child's parents or caregivers add; they decide what to record and can delete it.",
        ],
      },
      {
        heading: "Changes",
        paragraphs: ["When this policy changes, we update the date above and describe the change in the release notes."],
      },
    ],
  },
  "zh-CN": {
    title: "隐私政策",
    description: "App Space、宝宝日志和 Machine Space 保存哪些数据、用来做什么，以及怎么删除。",
    updated: `最后更新：${PRIVACY_UPDATED}`,
    intro:
      "Agent Space 让家庭或团队通过网页和各自连接的 AI agent 共享空间。本政策适用于基于它构建的产品：App Space（appspace.littlelittlecloud.com，用对话搭建的共享应用）、宝宝日志（feed.littlelittlecloud.com）和 Machine Space（machine.littlelittlecloud.com，共享电脑），介绍页 agentspace.littlelittlecloud.com，这些产品的 MCP 服务器、三个网站共用的登录服务 auth.littlelittlecloud.com，以及这些产品的 Claude 插件。",
    sections: [
      {
        heading: "我们存储什么",
        paragraphs: [
          "你的账号：邮箱地址和名字。登录使用发到邮箱的一次性验证码，没有密码。共用的登录服务也保存一份你的邮箱地址和名字，让同一个账号可以用于三个网站。",
          "登录会话：每个已登录会话的 IP 地址和浏览器 user agent，用于保障安全。",
          "你和空间成员放进空间的内容：应用的代码、页面和数据，各类记录（如家务、投票、支出、喂奶），上传的照片、语音、PDF 等文件；共享电脑则包括运行的命令及其输出。",
          "每台共享电脑：名称、操作系统、连接器版本、设置，以及从它共享的文件夹名。agent 在上面看到的截图和网页内容会经过我们的服务器传给 agent；我们不保存截图。",
          "每次修改的活动记录：谁改的、什么时候、通过哪个连接（网页或某个 agent，如 Claude）。",
          "Agent 连接：你授权了哪个 agent 客户端、它能使用哪个空间，以及发给它的访问令牌。这些令牌由共用的登录服务签发和保存。",
          "通知：你开启通知的每台设备的推送订阅，以及你的通知和免打扰设置。",
          "用量：每个空间的工具调用、应用运行和资源用量，以及所有者的额度，用于限额和计费。",
          "如果你付款：你的档位、起止日期、付款金额，以及 Stripe 给你的客户编号。银行卡信息只交给 Stripe，我们看不到。",
        ],
      },
      {
        heading: "我们如何使用",
        paragraphs: [
          "仅用于运行服务：向你和空间成员展示空间、响应 agent 的工具调用、发送登录邮件、套餐用量提醒邮件和你开启的通知、执行角色权限和限额、保障服务安全。我们不出售你的数据，不投放广告，也不用你的数据训练 AI 模型。我们不使用任何统计分析或追踪 cookie。",
        ],
      },
      {
        heading: "谁能看到",
        paragraphs: [
          "空间的数据只有它的成员能按各自角色（所有者、管理员、成员、查看者）看到，以及他们连接的 agent。文件只提供给成员。",
          "当你连接 Claude、ChatGPT 等 agent 时，该 agent 会收到它调用的工具的结果，并由其提供方按自己的隐私政策处理。",
          "服务运行在 Cloudflare（Workers、D1、R2、KV、Queues、Images、Email）上，由其代我们处理数据。推送通知经由你浏览器的推送服务（如 Apple、Google 或 Mozilla）。",
          "付款由 Stripe 在它自己的页面上处理，并以 Link 的名义作为卖方：我们把你的邮箱地址给它，姓名、账单地址和付款信息由你直接填写，并由它按自己的隐私政策保存。",
          "应用的操作可以把数据发送到该应用列出的网站，且只能发送到这些网站；成员可以看到应用使用了哪些网站。",
          "只有在法律要求时我们才会披露数据。",
        ],
      },
      {
        heading: "照片",
        paragraphs: ["服务保存和展示的图片会去除位置（GPS）和相机元数据。"],
      },
      {
        heading: "保存多久",
        paragraphs: [
          "记录会一直保留，直到成员删除。删除的条目和文件 30 天内可以撤销恢复，之后文件会被移除。所有者删除空间后，其记录和文件会被清除。过期的登录验证码和会话会失效并被清理。",
        ],
      },
      {
        heading: "你的选择",
        paragraphs: [
          "你可以随时删除条目和你拥有的空间、退出空间、撤销 agent 的连接、关闭通知。",
          "如需获取你的数据副本、更正数据，或删除账号及其拥有的一切，请用你的登录邮箱发邮件到 support@littlelittlecloud.com。",
        ],
      },
      {
        heading: "儿童",
        paragraphs: ["账号面向成年人。宝宝日志中有关孩子的信息由其父母或照顾者添加，由他们决定记录什么，也可以删除。"],
      },
      {
        heading: "变更",
        paragraphs: ["本政策变更时，我们会更新上方日期，并在更新说明中说明变更内容。"],
      },
    ],
  },
};
