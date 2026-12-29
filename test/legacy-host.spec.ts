import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker, { movedSpaceRedirect } from "../src/index";
import type { Env } from "../src/env";
import { FeedHome } from "../src/sites/feed/home";
import { appEnv } from "./helpers";

const PROJECT = "https://agentspace.littlelittlecloud.com";
const APP = "https://appspace.littlelittlecloud.com";
const prodLike = { ...appEnv, APP_URL: APP, PROJECT_URL: PROJECT };

async function fetchFrom(url: string, init?: RequestInit, env: Env = prodLike) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("the project's address, where App Space used to be", () => {
  it("introduces the project and links to its products, in both languages", async () => {
    for (const [path, lang] of [["/", "en"], ["/zh", "zh-CN"]] as const) {
      const res = await fetchFrom(PROJECT + path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain("· Agent Space</title>");
      expect(html).toContain(`<link rel="canonical" href="${PROJECT}${path}"/>`);
      for (const host of ["appspace", "feed", "machine"]) expect(html).toContain(`href="https://${host}.littlelittlecloud.com"`);
      // Nobody signs in here, and it is not an app to install.
      expect(html).not.toContain('href="/login"');
      expect(html).not.toContain('rel="manifest"');
    }
    expect((await fetchFrom(`${PROJECT}/`, { headers: { "accept-language": "zh-CN" } })).headers.get("location")).toBe("/zh");
  });

  it("does not present Agent Space as an open-source project on any public page", async () => {
    for (const host of [PROJECT, APP]) {
      for (const path of ["/", "/zh", "/privacy", "/zh/privacy", "/terms", "/zh/terms", "/releases", "/zh/releases"]) {
        const res = await fetchFrom(host + path);
        expect(res.status, host + path).toBe(200);
        expect(await res.text(), host + path).not.toMatch(/github\.com\/LittleLittleCloud|open.source|开源/i);
      }
    }
    for (const locale of ["en", "zh-CN"] as const) expect(String(await FeedHome({ locale }))).not.toMatch(/open.source|开源/i);
  });

  it("keeps the privacy policy, the release notes, robots.txt and a sitemap of its own", async () => {
    for (const path of ["/privacy", "/zh/privacy", "/terms", "/zh/terms", "/releases", "/zh/releases"]) {
      const res = await fetchFrom(PROJECT + path);
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain(`<link rel="canonical" href="${PROJECT}${path}"/>`);
    }
    expect(await (await fetchFrom(`${PROJECT}/robots.txt`)).text()).toContain(`Sitemap: ${PROJECT}/sitemap.xml`);
    expect(await (await fetchFrom(`${PROJECT}/sitemap.xml`)).text()).toContain(`<loc>${PROJECT}/zh/privacy</loc>`);
    expect((await fetchFrom(`${PROJECT}/locale/zh-CN?next=%2Fprivacy`)).headers.get("location")).toBe("/zh/privacy");
  });

  it("sends every other path to the same one on App Space, in one hop", async () => {
    for (const path of ["/spaces/abc?x=1", "/spaces/abc/activity", "/invite/token1", "/login/code?email=a%40b.c&code=123456", "/agents"]) {
      const res = await fetchFrom(PROJECT + path);
      expect(res.status, path).toBe(308);
      expect(res.headers.get("location")).toBe(APP + path);
    }
    // Agents' requests too, with their method.
    for (const path of ["/mcp", "/mcp/spaces/s1", "/oauth/token", "/.well-known/oauth-protected-resource/mcp", "/api/spaces"]) {
      const res = await fetchFrom(PROJECT + path, { method: "POST", body: "{}" });
      expect(res.status, path).toBe(308);
      expect(res.headers.get("location")).toBe(APP + path);
    }
    expect(new URL((await fetchFrom(`${PROJECT}//evil.example/x`)).headers.get("location")!).host).toBe("appspace.littlelittlecloud.com");
  });

  it("leaves App Space's own address and deployments without a project page alone", async () => {
    expect((await fetchFrom(`${APP}/spaces`)).headers.get("location")).toBe("/login?next=/spaces");
    expect((await fetchFrom(`${PROJECT}/spaces`, {}, appEnv)).headers.get("location")).toBe("/login?next=/spaces");
  });
});

describe("moved spaces", () => {
  it("redirects a moved space's page, API and MCP address to its new host, keeping the method", async () => {
    await appEnv.DB.prepare("INSERT INTO space_moved (space_id, host) VALUES ('moved1', 'feed.littlelittlecloud.com')").run();
    // From the old address as well: straight there, not through App Space.
    for (const host of [PROJECT, APP]) {
      for (const path of ["/spaces/moved1", "/spaces/moved1/trends?x=1", "/api/spaces/moved1/tools/feeding_log", "/mcp/spaces/moved1"]) {
        const res = await fetchFrom(host + path, { method: "POST", body: "{}" });
        expect(res.status).toBe(308);
        expect(res.headers.get("location")).toBe(`https://feed.littlelittlecloud.com${path}`);
      }
    }
  });

  it("leaves other spaces, other paths and the new host itself alone", async () => {
    await appEnv.DB.prepare("INSERT INTO space_moved (space_id, host) VALUES ('moved2', 'machine.littlelittlecloud.com')").run();
    expect(await movedSpaceRedirect(new Request(`${APP}/spaces/other`), appEnv)).toBeNull();
    expect(await movedSpaceRedirect(new Request(`${APP}/spacesmoved2`), appEnv)).toBeNull();
    expect(await movedSpaceRedirect(new Request("https://machine.littlelittlecloud.com/spaces/moved2"), appEnv)).toBeNull();
  });
});
