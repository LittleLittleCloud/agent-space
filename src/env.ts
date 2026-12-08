import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type NotifyMessage = { spaceId: string; seq: number };

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  NOTIFY_QUEUE: Queue<NotifyMessage>;
  /** One Durable Object per machine of a machine space (src/spaces/machine/do.ts). */
  MACHINE: DurableObjectNamespace<import("./spaces/machine/do").MachineDO>;
  EMAIL: SendEmail;
  APP_URL: string;
  APP_ENVIRONMENT: string;
  /** Comma-separated old hostnames that permanently redirect to APP_URL (same path and query). */
  LEGACY_HOSTS?: string;
  /** Set at deploy: the tag in production ("v0.2.0"), "main@<sha>" on preview, "pr-<n>@<sha>" on PR previews. */
  APP_VERSION?: string;
  EMAIL_FROM: string;
  AUTH_REQUIRE_EMAIL_VERIFICATION: string;
  BETTER_AUTH_SECRET: string;
  CONSENT_SECRET: string;
  VAPID_SUBJECT: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
};
