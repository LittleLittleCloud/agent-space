import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type NotifyMessage = { spaceId: string; seq: number };

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  NOTIFY_QUEUE: Queue<NotifyMessage>;
  EMAIL: SendEmail;
  APP_URL: string;
  APP_ENVIRONMENT: string;
  EMAIL_FROM: string;
  AUTH_REQUIRE_EMAIL_VERIFICATION: string;
  BETTER_AUTH_SECRET: string;
  CONSENT_SECRET: string;
  VAPID_SUBJECT: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
};
