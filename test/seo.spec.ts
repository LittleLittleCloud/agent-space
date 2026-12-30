import { describe, expect, it } from "vitest";

import { localizedPath, PUBLIC_PATHS, switchLocale } from "../src/seo";
import { site } from "../src/sites";
import { appEnv, BASE, request, signUp } from "./helpers";

const get = (path: string, headers: Record<string, string> = {}) => request(path, { headers, redirect: "manual" });

describe("one URL per language", () => {
  it.each(PUBLIC_PATHS)("%s: English at the plain path, Chinese under /zh, linked to each other", async (path) => {
    for (const [locale, lang] of [["en", "en"], ["zh-CN", "zh-CN"]] as const) {
      const url = localizedPath(path, locale);
      // The /zh address is Chinese whatever the browser asks for.
      const res = await get(url, locale === "zh-CN" ? { "accept-language": "en", cookie: "locale=en" } : {});
      expect(res.status, url).toBe(200);
      const html = await res.text();
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain(`<link rel="canonical" href="${BASE}${url}"/>`);
      expect(html).toContain(`<meta property="og:url" content="${BASE}${url}"/>`);
      expect(html).toContain(`<link rel="alternate" hreflang="en" href="${BASE}${path}"/>`);
      expect(html).toContain(`<link rel="alternate" hreflang="zh" href="${BASE}${localizedPath(path, "zh-CN")}"/>`);
      expect(html).toContain(`<link rel="alternate" hreflang="x-default" href="${BASE}${path}"/>`);
      expect(html).toMatch(/<meta name="description" content="[^"]{10,}"/);
      expect(html).toContain(`<meta property="og:image" content="${BASE}${site.ogImage[locale]}"/>`);
      expect((await appEnv.ASSETS.fetch(`${BASE}${site.ogImage[locale]}`)).headers.get("content-type")).toBe("image/png");
    }
  });

  it("sends Chinese readers of a plain address to the Chinese one, unless they chose English", async () => {
    const zh = await get("/privacy?x=1", { "accept-language": "zh-CN,zh;q=0.9" });
    expect(zh.status).toBe(302);
    expect(zh.headers.get("location")).toBe("/zh/privacy?x=1");
    expect(zh.headers.get("vary")).toContain("Accept-Language");
    expect((await get("/", { cookie: "locale=zh-CN" })).headers.get("location")).toBe("/zh");
    expect((await get("/privacy", { "accept-language": "zh-CN", cookie: "locale=en" })).status).toBe(200);
    expect((await get("/zh/")).headers.get("location")).toBe("/zh");
    for (const [from, to] of [["/zh-CN", "/zh"], ["/zh-CN/", "/zh"], ["/zh-CN/privacy?x=1", "/zh/privacy?x=1"]] as const) {
      const res = await get(from);
      expect(res.status, from).toBe(301);
      expect(res.headers.get("location"), from).toBe(to);
    }
  });

  it("the language switch opens the same page in the other language", async () => {
    expect((await get("/locale/en?next=%2Fzh%2Fprivacy")).headers.get("location")).toBe("/privacy");
    expect((await get("/locale/zh-CN?next=%2Freleases")).headers.get("location")).toBe("/zh/releases");
    expect((await get("/locale/en?next=%2Fzh")).headers.get("location")).toBe("/");
    expect(switchLocale("/spaces/abc?draft", "zh-CN")).toBe("/spaces/abc?draft");
    expect(switchLocale("/zh/releases#v0.2.0", "en")).toBe("/releases#v0.2.0");
  });

  it("takes signed-in people from either home page to their spaces", async () => {
    const { cookie } = await signUp("Reader");
    for (const path of ["/", "/zh"]) expect((await get(path, { cookie })).headers.get("location"), path).toBe("/spaces");
  });
});

describe("what search engines may index", () => {
  it("keeps sign-in, invitation, space and missing pages out", async () => {
    const { cookie } = await signUp("Private");
    for (const path of ["/login", "/login/code", "/invite/nope", "/spaces", "/settings", "/no-such-page"]) {
      const html = await (await get(path, { cookie })).text();
      expect(html, path).toContain('<meta name="robots" content="noindex"/>');
      expect(html, path).not.toContain('rel="canonical"');
    }
  });

  it("keeps whole deployments out unless they are production", async () => {
    expect(await (await get("/")).text()).toContain('<meta name="robots" content="noindex"/>');
    const before = appEnv.APP_ENVIRONMENT;
    try {
      (appEnv as { APP_ENVIRONMENT: string }).APP_ENVIRONMENT = "production";
      expect(await (await get("/")).text()).not.toContain("noindex");
    } finally {
      (appEnv as { APP_ENVIRONMENT: string }).APP_ENVIRONMENT = before;
    }
  });

  it("serves robots.txt and a sitemap with every public page in both languages", async () => {
    const robots = await (await get("/robots.txt")).text();
    expect(robots).toContain(`Sitemap: ${BASE}/sitemap.xml`);
    const res = await get("/sitemap.xml");
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(PUBLIC_PATHS.flatMap((p) => [`${BASE}${localizedPath(p, "zh-CN")}`, `${BASE}${p}`]));
  });
});

it("serves the site's own icon at /favicon.ico, and every site has one", async () => {
  const res = await get("/favicon.ico");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toMatch(/^image\//);
  const files = await Promise.all(["/icon.ico", "/feed/icon.ico", "/machine/icon.ico"].map(async (path) => new Uint8Array(await (await appEnv.ASSETS.fetch(`${BASE}${path}`)).arrayBuffer())));
  for (const file of files) expect([...file.slice(0, 4)]).toEqual([0, 0, 1, 0]);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(files[0]);
});
