import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/** Queue messages: an activity to fan out, a reminder to deliver, an app's action whose time has come, or a deleted space's files and Durable Objects to purge. */
export type NotifyMessage =
  | { kind?: "activity"; spaceId: string; seq: number }
  | { kind: "reminder"; spaceId: string; key: string }
  | { kind: "app_run"; spaceId: string; action: string; schedule: import("./platform/schedule").Schedule; dueAt: number }
  | { kind: "purge_space"; spaceId: string };

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  OAUTH_KV: KVNamespace;
  /** Set per request by our own OAuth provider; absent when AUTH is bound. */
  OAUTH_PROVIDER: OAuthHelpers;
  NOTIFY_QUEUE: Queue<NotifyMessage>;
  /** Uploaded files, keyed spaces/<space_id>/<blob_id>/<variant>. */
  BLOBS: R2Bucket;
  /** msc releases: latest.json ({ version }) and <version>/msc-<target> (.github/workflows/msc.yml). */
  MSC: R2Bucket;
  /** Re-encodes uploaded images (resize, WebP, EXIF orientation). */
  IMAGES: ImagesBinding;
  /** One Durable Object per machine of a machine space (src/spaces/machine/do.ts). */
  MACHINE: DurableObjectNamespace<import("./spaces/machine/do").MachineDO>;
  /** One Durable Object per app space: its code and state, calls one at a time (src/spaces/app/do.ts). */
  APP_SPACE: DurableObjectNamespace<import("./spaces/app/do").AppSpaceDO>;
  /** Loads Dynamic Workers for code that space owners wrote. Use it only through src/platform/code-runner.ts. */
  CODE_LOADER: WorkerLoader;
  /** Workers Rate Limiting for the pairing endpoints (wrangler.jsonc › ratelimits); absent → not limited. */
  PAIRING_LIMIT?: RateLimit;
  EMAIL: SendEmail;
  /** The shared sign-in service; absent → this app signs users in itself (src/platform/auth-service.ts). */
  AUTH?: import("./platform/auth-service").AuthService;
  /** auth's origin, where MCP clients are sent to authorize. Required with AUTH. */
  AUTH_ISSUER?: string;
  /** The shared billing service; absent → this app keeps credit and bills itself (src/platform/billing-service.ts). */
  BILLING?: import("./platform/billing-service").BillingService;
  APP_URL: string;
  APP_ENVIRONMENT: string;
  /** Comma-separated space type ids this deployment serves (src/spaces/registry.ts); unset → every type. */
  SPACE_TYPES?: string;
  /** Comma-separated space type ids the root /mcp serves; unset → app. */
  ROOT_SPACE_TYPES?: string;
  /** The Agent Space project's own address: its introduction page, and redirects to APP_URL for everything else. */
  PROJECT_URL?: string;
  /** Set at deploy: the tag in production ("v0.2.0"), "main@<sha>" on preview, "pr-<n>@<sha>" on PR previews. */
  APP_VERSION?: string;
  EMAIL_FROM: string;
  AUTH_REQUIRE_EMAIL_VERIFICATION: string;
  BETTER_AUTH_SECRET: string;
  VAPID_SUBJECT: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
};
