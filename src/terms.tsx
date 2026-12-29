import type { Locale } from "./i18n";

/**
 * The terms shown at /terms, with the rules for refunds. Keep them true to what the products and the
 * shared billing do: when that changes, update both languages here and bump UPDATED. Prices and the
 * limits of the plans are not repeated here; the usage page shows them.
 */
export const TERMS_UPDATED = "2026-12-28";

type Section = { id?: string; heading: string; paragraphs: string[] };

export const TERMS: Record<Locale, { title: string; description: string; updated: string; intro: string; sections: Section[] }> = {
  en: {
    title: "Terms and refunds",
    description: "The rules for using App Space, Baby Log and Machine Space, and how paying, cancelling and refunds work.",
    updated: `Last updated ${TERMS_UPDATED}`,
    intro:
      "These terms are between you and Little Little Cloud. They cover App Space, Baby Log and Machine Space, their MCP servers and the sign-in service they share. By using them you agree to these terms.",
    sections: [
      {
        heading: "Your account",
        paragraphs: [
          "Accounts are for adults. You sign in with a code sent to your email, so keep that mailbox secure. You are responsible for what happens under your account, including what the agents you connect do.",
        ],
      },
      {
        heading: "Your content",
        paragraphs: [
          "What you put in a space stays yours. You let us store and process it only to run the service for you and the members of your spaces. The privacy policy says what we keep and who can see it.",
          "Only add content you have the right to use and share.",
        ],
      },
      {
        heading: "What is not allowed",
        paragraphs: [
          "Do not use the service to break the law, harm or deceive others, send spam, spread malware, or reach computers, accounts or data without permission. Do not attack the service, get around its limits, or resell it.",
          "We may pause a space or an account that does this. Unless it is urgent or the law prevents it, we tell you first.",
        ],
      },
      {
        heading: "Agents, apps and your computers",
        paragraphs: [
          "AI agents make mistakes. Check what an agent builds, records or runs before you rely on it.",
          "In Machine Space, commands run on your own computers with the rights you gave the program you installed there. Connect only computers you may control, invite only people you trust, and keep backups.",
          "Baby Log is a record, not medical advice. Ask a doctor about your child's health.",
        ],
      },
      {
        heading: "Plans and payment",
        paragraphs: [
          "Each product has its own plan. The usage page shows the plans, their limits and prices, and what you have used. Without a subscription nothing is charged.",
          "Payments are handled by Stripe, which sells the subscriptions and credit for us as Link and adds tax where it applies. Its own terms, shown when you pay, also apply. It does not sell in every country.",
          "A subscription renews every month or year until you cancel it. If a renewal cannot be charged, the plan stays for 7 days so that you can pay; then the Free plan applies.",
          "Credit you add does not expire. It is used for products you have a Pro plan for, once the plan's included usage is used up. It is not money: it cannot be transferred or exchanged for cash, except as a refund below. When both are used up, what costs money pauses; we never charge you more on our own.",
          "If we raise the price of your subscription or reduce what it includes, we email you at least 30 days before it applies to you, and you can cancel before then.",
        ],
      },
      {
        id: "refunds",
        heading: "Cancelling and refunds",
        paragraphs: [
          "You can cancel at any time on the usage page, under managing your payments. The plan then stays until the end of the period you paid for, and is not renewed. We do not refund the rest of that period, except as follows.",
          "Subscriptions: if you subscribed or renewed by mistake, or the plan is not what you expected, ask within 14 days of the payment and we refund it. The plan ends with the refund. We may refuse if most of the included usage is used, or if you ask repeatedly.",
          "Credit: we refund the part you have not used, within 60 days of the payment.",
          "To ask, email support@littlelittlecloud.com from the address you sign in with, or ask Link support, which is linked in your receipt. The refund goes back to the way you paid, with the tax on it.",
          "Your country's law may give you more rights to cancel or to a refund. These terms do not limit them.",
        ],
      },
      {
        heading: "Changes and ending",
        paragraphs: [
          "We may change or stop features. If we shut down a product, we tell you at least 30 days before, so that you can get your data, and refund the unused part of your subscription and credit.",
          "You can stop using the service at any time. To delete your account and everything it owns, email support@littlelittlecloud.com; cancel your subscriptions first.",
        ],
      },
      {
        heading: "What we do not promise",
        paragraphs: [
          "We work to keep the service running and your data safe, but provide it as it is, without a guarantee that it is always available or free of errors.",
          "As far as the law allows, we are not liable for indirect losses, such as lost profit or lost data, and our total liability is limited to what you paid us in the 12 months before. This does not limit liability that cannot be limited by law.",
        ],
      },
      {
        heading: "Changes to these terms",
        paragraphs: ["When these terms change, we update the date above and describe the change in the release notes. Changes that matter to what you pay are also sent by email."],
      },
    ],
  },
  "zh-CN": {
    title: "服务条款与退款",
    description: "使用 App Space、宝宝日志和 Machine Space 的规则，以及付款、取消和退款的办法。",
    updated: `最后更新：${TERMS_UPDATED}`,
    intro: "本条款是你和 Little Little Cloud 之间的约定，适用于 App Space、宝宝日志和 Machine Space，它们的 MCP 服务器，以及共用的登录服务。使用这些服务即表示你同意本条款。",
    sections: [
      {
        heading: "你的账号",
        paragraphs: ["账号面向成年人。登录使用发到邮箱的验证码，请保管好这个邮箱。你的账号下发生的事由你负责，包括你连接的 agent 所做的操作。"],
      },
      {
        heading: "你的内容",
        paragraphs: [
          "你放进空间的内容仍归你所有。你允许我们存储和处理这些内容，但仅限于为你和空间成员运行服务。我们保存什么、谁能看到，见隐私政策。",
          "请只添加你有权使用和分享的内容。",
        ],
      },
      {
        heading: "不允许的行为",
        paragraphs: [
          "不得利用本服务违法、伤害或欺骗他人、发送垃圾信息、传播恶意软件，或未经许可访问他人的电脑、账号或数据。不得攻击本服务、绕过限额或转售本服务。",
          "出现这类行为时，我们可能暂停相关空间或账号。除非情况紧急或法律不允许，我们会事先通知你。",
        ],
      },
      {
        heading: "Agent、应用和你的电脑",
        paragraphs: [
          "AI agent 会出错。使用 agent 搭建、记录或运行的东西之前，请先检查。",
          "在 Machine Space 里，命令在你自己的电脑上运行，权限就是你给所安装程序的权限。请只连接你有权控制的电脑，只邀请你信任的人，并做好备份。",
          "宝宝日志只是记录，不是医疗建议。孩子的健康问题请咨询医生。",
        ],
      },
      {
        heading: "套餐和付款",
        paragraphs: [
          "每个产品有各自的套餐。用量页显示有哪些套餐、限额、价格和你的用量。不订阅就不会收费。",
          "付款由 Stripe 处理，它以 Link 的名义代为销售订阅和余额，部分地区会另加税。付款时显示的 Stripe 条款同样适用。有些国家和地区不能购买。",
          "订阅每月或每年自动续费，直到你取消。续费扣款失败时，套餐会保留 7 天让你补交，之后转为 Free。",
          "充值的余额不会过期。你订阅了 Pro 的产品在用完套餐包含的用量后，会从余额里扣。余额不是货币，不能转让，除按下文退款外也不能兑换现金。两者都用完后，需要花钱的操作会暂停，我们不会自行多扣你的钱。",
          "如果我们提高你的订阅价格或减少包含的内容，会在对你生效前至少 30 天发邮件通知，你可以在那之前取消。",
        ],
      },
      {
        id: "refunds",
        heading: "取消和退款",
        paragraphs: [
          "你可以随时在用量页的付款管理里取消订阅。取消后套餐会用到已付费的那一期结束，不再续费。除以下情况外，剩余时间不退款。",
          "订阅：如果是误订、误续费，或者套餐和你预期的不同，请在付款后 14 天内提出，我们会退款，套餐随退款结束。如果包含的用量已经用掉大半，或者反复要求退款，我们可能拒绝。",
          "充值：付款后 60 天内，可以退还没用掉的部分。",
          "申请退款请用你的登录邮箱发邮件到 support@littlelittlecloud.com，或通过收据里的链接联系 Link 客服。退款连同相应的税款会按原付款方式退回。",
          "你所在国家或地区的法律可能给你更多取消或退款的权利，本条款不限制这些权利。",
        ],
      },
      {
        heading: "服务变更和终止",
        paragraphs: [
          "我们可能修改或停止某些功能。如果要关闭某个产品，我们会至少提前 30 天通知，让你取走数据，并退还订阅和余额中没用掉的部分。",
          "你可以随时停止使用。要删除账号及其拥有的一切，请发邮件到 support@littlelittlecloud.com，并先取消订阅。",
        ],
      },
      {
        heading: "我们不保证的事",
        paragraphs: [
          "我们会尽力保持服务正常、数据安全，但服务按现状提供，不保证始终可用或没有错误。",
          "在法律允许的范围内，我们不对利润损失、数据丢失等间接损失负责，全部责任以你此前 12 个月付给我们的金额为限。法律规定不能限制的责任不受此影响。",
        ],
      },
      {
        heading: "条款变更",
        paragraphs: ["本条款变更时，我们会更新上方日期，并在更新说明中说明变更内容。影响付款的变更还会发邮件通知。"],
      },
    ],
  },
};
