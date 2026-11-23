import type { Env } from "./env";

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

export function magicLinkEmail(to: string, url: string): Email {
  return {
    to,
    subject: "Sign in to Agent Space",
    text: `Open this link to sign in (valid for 15 minutes):\n${url}\n\nIf you did not ask for it, ignore this email.`,
    html: `<p>Open this link to sign in (valid for 15 minutes):</p><p><a href="${escape(url)}">Sign in to Agent Space</a></p><p>If you did not ask for it, ignore this email.</p>`,
  };
}

export function invitationEmail(to: string, inviter: string, spaceName: string, url: string): Email {
  return {
    to,
    subject: `${inviter} invited you to "${spaceName}"`,
    text: `${inviter} invited you to the space "${spaceName}" on Agent Space.\nAccept: ${url}\nThe link expires in 7 days.`,
    html: `<p>${escape(inviter)} invited you to the space <strong>${escape(spaceName)}</strong> on Agent Space.</p><p><a href="${escape(url)}">Accept the invitation</a></p><p>The link expires in 7 days.</p>`,
  };
}
