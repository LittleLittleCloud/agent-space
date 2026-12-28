import type { Env } from "./env";
import type { Locale } from "./i18n";
import { messagesFor } from "./i18n/messages";
import type { UsageNotice } from "./platform/usage-emails";
import { brandOf, site } from "./sites";

export type Email = { /** Sender name: the product's. */ from: string; to: string; subject: string; text: string; html: string };

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendEmail(env: Env, email: Email) {
  if (env.APP_ENVIRONMENT !== "production") {
    // Local and test: the code and link are all a developer needs.
    console.log(`[email] to=${email.to} subject=${email.subject}\n${email.text}`);
    if (env.APP_ENVIRONMENT === "test") return;
  }
  await env.EMAIL.send({
    from: { name: email.from, email: env.EMAIL_FROM },
    to: email.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
}

// Layout ---------------------------------------------------------------------------
// Email clients ignore <style> blocks and modern CSS unevenly, so this is the
// old dependable kind: nested tables, inline styles, a 520px column, system fonts.

const COLORS = { page: "#f7f6f2", card: "#ffffff", ink: "#1d2421", muted: "#5f6b66", line: "#dfe3df", accent: "#2f6f5e", tint: "#eef4f1" };
const FONT = `-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",Helvetica,Arial,sans-serif`;

type Block = string;

const paragraph = (text: string, muted = false): Block =>
  `<p style="margin:0 0 16px;font-size:${muted ? 14 : 16}px;line-height:1.6;color:${muted ? COLORS.muted : COLORS.ink};">${escape(text)}</p>`;

const codeBox = (code: string): Block =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr><td align="center" style="background:${COLORS.tint};border-radius:10px;padding:18px 12px;">` +
  `<span style="font-family:'SF Mono',SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:34px;line-height:1;font-weight:700;letter-spacing:10px;color:${COLORS.ink};">${escape(code)}</span>` +
  `</td></tr></table>`;

const button = (label: string, url: string): Block =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr><td style="border-radius:8px;background:${COLORS.accent};">` +
  `<a href="${escape(url)}" style="display:inline-block;padding:12px 22px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${escape(label)}</a>` +
  `</td></tr></table>`;

const fallbackLink = (intro: string, url: string): Block =>
  `<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:${COLORS.muted};">${escape(intro)}<br><a href="${escape(url)}" style="color:${COLORS.accent};word-break:break-all;">${escape(url)}</a></p>`;

function layout({ locale, preheader, heading, blocks, footer }: { locale: Locale; preheader: string; heading: string; blocks: Block[]; footer: string }) {
  const lang = messagesFor(locale).lang;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escape(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.page};font-family:${FONT};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td style="padding:0 4px 16px;">
<span style="display:inline-block;width:28px;height:28px;border-radius:8px;background:${COLORS.accent};color:#ffffff;font-size:15px;font-weight:700;line-height:28px;text-align:center;vertical-align:middle;">${escape(site.mark)}</span>
<span style="font-size:16px;font-weight:700;color:${COLORS.ink};vertical-align:middle;padding-left:8px;">${escape(brandOf(locale))}</span>
</td></tr>
<tr><td style="background:${COLORS.card};border:1px solid ${COLORS.line};border-radius:14px;padding:28px 28px 12px;">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;color:${COLORS.ink};">${escape(heading)}</h1>
${blocks.join("\n")}
</td></tr>
<tr><td style="padding:16px 4px 0;font-size:12px;line-height:1.5;color:${COLORS.muted};">${escape(footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// Emails ---------------------------------------------------------------------------

/** The code is in the subject too, so it can be read off a notification. */
export function signInCodeEmail(to: string, code: string, url: string, locale: Locale): Email {
  const m = messagesFor(locale).email;
  const brand = brandOf(locale);
  return {
    from: brand,
    to,
    subject: m.codeSubject(code, brand),
    text: [m.codeHeading, "", m.codeIntro, "", `    ${code}`, "", m.codeExpires, "", m.codeLinkIntro(brand), url, "", m.ignore(brand)].join("\n"),
    html: layout({
      locale,
      preheader: m.codeSubject(code, brand),
      heading: m.codeHeading,
      blocks: [paragraph(m.codeIntro), codeBox(code), paragraph(m.codeExpires, true), paragraph(m.codeLinkIntro(brand)), button(m.codeButton(brand), url), fallbackLink(m.linkFallback, url)],
      footer: m.ignore(brand),
    }),
  };
}

/** Sent in the space's language: the invitee has no locale of their own yet. */
export function invitationEmail(to: string, inviter: string, spaceName: string, url: string, locale: Locale): Email {
  const m = messagesFor(locale).email;
  const brand = brandOf(locale);
  return {
    from: brand,
    to,
    subject: m.inviteSubject(inviter, spaceName),
    text: `${m.inviteBody(inviter, spaceName, brand)}\n\n${m.inviteAccept}: ${url}\n\n${m.inviteExpires}`,
    html: layout({
      locale,
      preheader: m.inviteBody(inviter, spaceName, brand),
      heading: m.inviteHeading,
      blocks: [paragraph(m.inviteBody(inviter, spaceName, brand)), button(m.inviteAccept, url), paragraph(m.inviteExpires, true), fallbackLink(m.linkFallback, url)],
      footer: m.inviteFooter(brand),
    }),
  };
}

/** The most serious notice first; it is the subject. */
export function usageEmail(to: string, notices: UsageNotice[], locale: Locale): Email {
  const { email: m } = messagesFor(locale);
  const brand = brandOf(locale);
  const url = `${site.origin}/usage`;
  const [first, ...others] = notices.map(({ item, level }) => m.usage.items[item][level - 1]!);
  return {
    from: brand,
    to,
    subject: first!.title,
    text: [first!.title, "", first!.body, ...others.flatMap((n) => ["", n.title, n.body]), "", `${m.usage.button}: ${url}`, "", m.usage.footer(brand)].join("\n"),
    html: layout({
      locale,
      preheader: first!.body,
      heading: first!.title,
      blocks: [paragraph(first!.body), ...others.map((n) => paragraph(`${n.title}${m.usage.stop}${n.body}`)), button(m.usage.button, url), fallbackLink(m.linkFallback, url)],
      footer: m.usage.footer(brand),
    }),
  };
}
