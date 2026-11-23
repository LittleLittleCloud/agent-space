import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { magicLink } from "better-auth/plugins";

import { createDb } from "./db/client";
import * as schema from "./db/schema";
import { magicLinkEmail, sendEmail } from "./email";
import type { Env } from "./env";
import { DEFAULT_LOCALE, localeFromHeaders } from "./i18n";

/**
 * Magic link is the primary sign-in (a family member gets an invite, clicks,
 * is in). Email + password exists only outside production (local dev, tests,
 * preview); in production the endpoints are off, not just hidden on the page.
 */
export function createAuth(env: Env) {
  return betterAuth({
    appName: "Agent Space",
    baseURL: env.APP_URL,
    trustedOrigins: [env.APP_URL],
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(createDb(env), { provider: "sqlite", schema }),
    emailAndPassword: {
      enabled: env.APP_ENVIRONMENT !== "production",
      requireEmailVerification: env.AUTH_REQUIRE_EMAIL_VERIFICATION === "true",
    },
    plugins: [
      magicLink({
        expiresIn: 15 * 60,
        storeToken: "hashed",
        rateLimit: { window: 60, max: 5 },
        // The person asking for the link reads it: use their browser's language.
        sendMagicLink: ({ email, url }, ctx) =>
          sendEmail(env, magicLinkEmail(email, url, ctx?.request ? localeFromHeaders(ctx.request.headers) : DEFAULT_LOCALE)),
      }),
    ],
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      database: { generateId: () => crypto.randomUUID() },
    },
  });
}

export type SessionUser = { id: string; email: string; name: string };

export async function getSessionUser(env: Env, headers: Headers): Promise<SessionUser | null> {
  const session = await createAuth(env).api.getSession({ headers });
  return session ? { id: session.user.id, email: session.user.email, name: session.user.name } : null;
}
