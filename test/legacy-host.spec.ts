import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker, { legacyRedirect } from "../src/index";
import { appEnv } from "./helpers";

const prodLike = { ...appEnv, APP_URL: "https://agentspace.littlelittlecloud.com", LEGACY_HOSTS: "feed.littlelittlecloud.com, old.example" };

describe("legacy hostnames", () => {
  it("redirects every path on an old host to the same path on APP_URL with 308", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://feed.littlelittlecloud.com/spaces/abc?x=1"), prodLike, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://agentspace.littlelittlecloud.com/spaces/abc?x=1");
  });

  it("keeps agents working: MCP and OAuth POSTs are redirected with their method preserved", () => {
    for (const path of ["/mcp", "/mcp/spaces/s1", "/token", "/.well-known/oauth-authorization-server"]) {
      const res = legacyRedirect(new Request(`https://FEED.littlelittlecloud.com${path}`, { method: "POST", body: "{}" }), prodLike);
      expect(res?.status).toBe(308);
      expect(res?.headers.get("location")).toBe(`https://agentspace.littlelittlecloud.com${path}`);
    }
    expect(legacyRedirect(new Request("https://old.example/"), prodLike)?.status).toBe(308);
  });

  it("leaves the current host and unconfigured environments alone", async () => {
    expect(legacyRedirect(new Request("https://agentspace.littlelittlecloud.com/mcp"), prodLike)).toBeNull();
    expect(legacyRedirect(new Request("https://feed.littlelittlecloud.com/"), appEnv)).toBeNull();
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("http://localhost:8787/health"), prodLike, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
  });
});
