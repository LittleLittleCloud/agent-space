import type { Env } from "./env";
import type { Locale } from "./i18n";
import { messagesFor } from "./i18n/messages";

type Email = { to: string; subject: string; text: string; html: string };

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendEmail(env: Env, email: Email) {
  if (env.APP_ENVIRONMENT !== "production") {
    // Local and test: the link is all a developer needs.
    console.log(`[email] to=${email.to} subject=${email.subject}\n${email.text}`);
    if (env.APP_ENVIRONMENT === "test") return;
  }
  await env.EMAIL.send({
    from: { name: "Agent Space", email: env.EMAIL_FROM },
    to: email.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
}

export function magicLinkEmail(to: string, url: string, locale: Locale): Email {
  const m = messagesFor(locale).email;
  return {
    to,
    subject: m.magicLinkSubject,
    text: `${m.magicLinkBody}\n${url}\n\n${m.ignore}`,
    html: `<p>${escape(m.magicLinkBody)}</p><p><a href="${escape(url)}">${escape(m.magicLinkButton)}</a></p><p>${escape(m.ignore)}</p>`,
  };
}

/** Sent in the space's language: the invitee has no locale of their own yet. */
export function invitationEmail(to: string, inviter: string, spaceName: string, url: string, locale: Locale): Email {
  const m = messagesFor(locale).email;
  return {
    to,
    subject: m.inviteSubject(inviter, spaceName),
    text: `${m.inviteBody(inviter, spaceName)}\n${m.inviteAccept}: ${url}\n${m.inviteExpires}`,
    html: `<p>${escape(m.inviteBody(inviter, spaceName))}</p><p><a href="${escape(url)}">${escape(m.inviteAccept)}</a></p><p>${escape(m.inviteExpires)}</p>`,
  };
}
