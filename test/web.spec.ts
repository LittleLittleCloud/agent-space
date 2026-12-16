import { describe, expect, it } from "vitest";

import { createFeedingSpace, request, signUp } from "./helpers";

async function page(path: string, cookie: string, lang = "en") {
  const res = await request(path, { headers: { cookie, "accept-language": lang }, redirect: "manual" });
  return { status: res.status, html: await res.text() };
}

describe("web shell", () => {
  it("serves every space view with the space's navigation", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);

    const home = await page(`/spaces/${spaceId}`, mom.cookie);
    expect(home.status).toBe(200);
    expect(home.html).toContain("小满的喂养记录");
    expect(home.html).toContain(`data-view="home"`);
    expect(home.html).toContain(`href="/spaces/${spaceId}/trends"`);
    expect(home.html).toContain(`href="/spaces/${spaceId}/activity"`);
    expect(home.html).toContain(`href="/spaces/${spaceId}/settings"`);
    expect(home.html).toContain("Trends");

    for (const view of ["trends", "album", "activity", "settings"]) {
      const res = await page(`/spaces/${spaceId}/${view}`, mom.cookie);
      expect(res.status, view).toBe(200);
      expect(res.html).toMatch(new RegExp(`href="/spaces/${spaceId}/${view}"[^>]*aria-current="page"|aria-current="page"[^>]*href="/spaces/${spaceId}/${view}"`));
    }
    expect((await page(`/spaces/${spaceId}/nonsense`, mom.cookie)).status).toBe(404);
  });

  it("localizes the shell and the type's view labels", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const { html } = await page(`/spaces/${spaceId}`, mom.cookie, "zh-CN");
    expect(html).toContain("成员</a>");
    expect(html).toContain("趋势");
    expect(html).toContain("相册");
    expect(html).toContain("切换空间");
  });

  it("has a page for creating a space and redirects visitors to sign in", async () => {
    const mom = await signUp("Mom");
    const create = await page("/spaces/new", mom.cookie);
    expect(create.status).toBe(200);
    expect(create.html).toContain('data-form="create-space"');
    expect(create.html).toContain('<select name="timezone"');
    expect(create.html).toContain('<option value="America/Los_Angeles">America/Los Angeles</option>');
    const visitor = await request("/spaces/new", { redirect: "manual" });
    expect(visitor.status).toBe(302);
    expect(visitor.headers.get("location")).toBe("/login?next=/spaces/new");
  });

  it("has an Agent page with the all-spaces and per-space MCP addresses", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const agents = await page("/agents", mom.cookie);
    expect(agents.status).toBe(200);
    expect(agents.html).toMatch(/data-copy="[^"]*\/mcp"/);
    expect(agents.html).toContain(`/mcp/spaces/${spaceId}</code>`);
    expect(agents.html).toMatch(/href="\/agents"[^>]*aria-current="page"/);
    const visitor = await request("/agents", { redirect: "manual" });
    expect(visitor.headers.get("location")).toBe("/login?next=/agents");
  });
});
