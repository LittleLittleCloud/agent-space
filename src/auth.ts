import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { emailOTP } from "better-auth/plugins";

import { createDb } from "./db/client";
import { grantStarterCredit } from "./platform/billing";
import * as schema from "./db/schema";
import { sendEmail, signInCodeEmail } from "./email";
import type { Env } from "./env";
import { DEFAULT_LOCALE, localeFromHeaders } from "./i18n";
import { safeNext } from "./lib/next";

/** Request header the login page sends with the page to continue to, so the email link can carry it. */
export const SIGN_IN_NEXT_HEADER = "x-sign-in-next";
export const SIGN_IN_CODE_MINUTES = 10;

/**
 * Sign-in is by a one-time code sent by email. The email also links to
 * /login/code, which fills the code in. A code rather than a magic link
 * because an agent app often runs the OAuth sign-in in its own embedded
 * browser, while email links open in the default browser: a session made
 * there never reaches the embedded one. A code can be typed wherever the
 * sign-in started.
 *
 * Email + password exists only outside production (local dev, tests,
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
      emailOTP({
        expiresIn: SIGN_IN_CODE_MINUTES * 60,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // A sign-in code may create the account; other OTP types are unused.
        sendVerificationOTP: async ({ email, otp, type }, ctx) => {
          if (type !== "sign-in") return;
          const headers = ctx?.request?.headers;
          const link = new URL("/login/code", env.APP_URL);
          link.searchParams.set("email", email);
          link.searchParams.set("code", otp);
          const next = headers?.get(SIGN_IN_NEXT_HEADER);
          if (next) link.searchParams.set("next", safeNext(next));
          // The person asking for the code reads it: use their browser's language.
          await sendEmail(env, signInCodeEmail(email, otp, link.toString(), headers ? localeFromHeaders(headers) : DEFAULT_LOCALE));
        },
      }),
    ],
    databaseHooks: {
      // Every new account starts with the one-time starter credit.
      user: { create: { after: async (created) => void (await grantStarterCredit(env, created.id)) } },
    },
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
