import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./drizzle"),
          APP_URL: "http://localhost:8787",
          APP_ENVIRONMENT: "test",
          BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-characters",
          CONNECTIONS_SECRET: "test-connections-secret-thirty-two-characters",
          GOOGLE_OAUTH_CLIENT_ID: "test-google-client",
          GOOGLE_OAUTH_CLIENT_SECRET: "test-google-secret",
          AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
          VAPID_PUBLIC_KEY: "",
          VAPID_PRIVATE_KEY: "",
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.spec.ts"],
    disableConsoleIntercept: true,
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
