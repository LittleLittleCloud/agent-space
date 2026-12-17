import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker, { legacyRedirect, movedSpaceRedirect } from "../src/index";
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

describe("moved spaces", () => {
  it("redirects a moved space's page, API and MCP address to its new host, keeping the method", async () => {
    await appEnv.DB.prepare("INSERT INTO space_moved (space_id, host) VALUES ('moved1', 'feed.littlelittlecloud.com')").run();
    for (const path of ["/spaces/moved1", "/spaces/moved1/trends?x=1", "/api/spaces/moved1/tools/feeding_log", "/mcp/spaces/moved1"]) {
      const res = await movedSpaceRedirect(new Request(`https://agentspace.littlelittlecloud.com${path}`, { method: "POST", body: "{}" }), appEnv);
      expect(res?.status).toBe(308);
      expect(res?.headers.get("location")).toBe(`https://feed.littlelittlecloud.com${path}`);
    }
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://agentspace.littlelittlecloud.com/spaces/moved1"), appEnv, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(308);
  });

  it("leaves other spaces, other paths and the new host itself alone", async () => {
    await appEnv.DB.prepare("INSERT INTO space_moved (space_id, host) VALUES ('moved2', 'machine.littlelittlecloud.com')").run();
    expect(await movedSpaceRedirect(new Request("https://agentspace.littlelittlecloud.com/spaces/other"), appEnv)).toBeNull();
    expect(await movedSpaceRedirect(new Request("https://agentspace.littlelittlecloud.com/spacesmoved2"), appEnv)).toBeNull();
    expect(await movedSpaceRedirect(new Request("https://machine.littlelittlecloud.com/spaces/moved2"), appEnv)).toBeNull();
  });
});
