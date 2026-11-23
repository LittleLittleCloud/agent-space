import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker from "../src/index";
import { RELEASES } from "../src/releases";
import { appEnv, BASE, request } from "./helpers";

async function pageWithVersion(path: string, version: string | undefined, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const { APP_VERSION: _ignored, ...rest } = appEnv;
  const res = await worker.fetch(new Request(`${BASE}${path}`, { headers }), version === undefined ? rest : { ...rest, APP_VERSION: version }, ctx);
  await waitOnExecutionContext(ctx);
  return res.text();
}

describe("version footer and release notes", () => {
  it("shows the deployed version and a release-notes link on every page", async () => {
    const home = await pageWithVersion("/", "v0.2.0", { "accept-language": "zh-CN" });
    expect(home).toContain('<footer class="site-footer">');
    expect(home).toMatch(/<span class="version" data-version="v0.2.0">v0.2.0<\/span>/);
    expect(home).toContain('<a href="/releases">更新说明</a>');

    const login = await pageWithVersion("/login", "main@abc1234", { "accept-language": "en" });
    expect(login).toContain(">main@abc1234</span>");
    expect(login).toContain('<a href="/releases">Release notes</a>');
  });

  it("falls back to dev when no version was injected", async () => {
    expect(await pageWithVersion("/", undefined)).toContain('data-version="dev"');
  });

  it("lists releases newest first in the viewer's language and marks the running one", async () => {
    const zh = await pageWithVersion("/releases", "v0.2.0", { "accept-language": "zh-CN" });
    expect(zh).toContain("<h1>更新说明</h1>");
    expect(zh).toContain("当前运行 v0.2.0");
    expect(zh.indexOf('id="v0.2.0"')).toBeLessThan(zh.indexOf('id="v0.1.0"'));
    expect(zh).toMatch(/id="v0.2.0">[\s\S]*?当前版本/);
    expect(zh).toContain("黄疸");

    const en = await request("/releases", { headers: { "accept-language": "en" } });
    expect(en.status).toBe(200);
    expect(await en.text()).toContain("Bulk import of past records");
  });

  it("keeps release data well-formed: unique versions, dates descending, both languages", () => {
    const versions = RELEASES.map((r) => r.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const r of RELEASES) {
      expect(r.version).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.notes.en.length).toBeGreaterThan(0);
      expect(r.notes["zh-CN"].length).toBe(r.notes.en.length);
    }
    const dates = RELEASES.map((r) => r.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});
