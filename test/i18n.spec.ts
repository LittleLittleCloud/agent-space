import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { invitationEmail, signInCodeEmail } from "../src/email";
import { fromAcceptLanguage, localeFromHeaders, matchLocale } from "../src/i18n";
import { appMessages, clientMessages } from "../src/i18n/messages";
import { feedingUiMessages } from "../src/spaces/feeding/ui-messages";
import { apiCall, appEnv, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

const headers = (init: Record<string, string>) => new Headers(init);

async function page(path: string, init: Record<string, string> = {}) {
  const res = await request(path, { headers: init });
  return { status: res.status, html: await res.text(), res };
}

/** Like apiCall, with extra request headers (Accept-Language, cookies). */
async function apiWith<T = any>(user: TestUser, method: string, path: string, body: unknown, extra: Record<string, string>) {
  const res = await request(`/api${path}`, {
    method,
    headers: { cookie: user.cookie, "content-type": "application/json", ...extra },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
}

describe("locale negotiation", () => {
  it("maps browser tags and honors q-values", () => {
    expect(matchLocale("zh-Hant-TW")).toBe("zh-CN");
    expect(matchLocale("en-GB")).toBe("en");
    expect(matchLocale("fr")).toBeNull();
    expect(fromAcceptLanguage("fr-FR,fr;q=0.9,zh-CN;q=0.8,en;q=0.7")).toBe("zh-CN");
    expect(fromAcceptLanguage("en;q=0.5, zh;q=0.9")).toBe("zh-CN");
    expect(fromAcceptLanguage("zh;q=0, en")).toBe("en");
    expect(fromAcceptLanguage("de, fr")).toBeNull();
  });

  it("prefers the locale cookie, then Accept-Language, then English", () => {
    expect(localeFromHeaders(headers({ cookie: "a=1; locale=en", "accept-language": "zh-CN" }))).toBe("en");
    expect(localeFromHeaders(headers({ cookie: "locale=klingon", "accept-language": "zh-CN" }))).toBe("zh-CN");
    expect(localeFromHeaders(headers({ "accept-language": "ja" }))).toBe("en");
    expect(localeFromHeaders(headers({}))).toBe("en");
  });

  it("ships complete catalogs for every locale", () => {
    const keys = (o: object) => Object.keys(o).sort();
    expect(keys(clientMessages["zh-CN"])).toEqual(keys(clientMessages.en));
    expect(keys(feedingUiMessages["zh-CN"])).toEqual(keys(feedingUiMessages.en));
    expect(keys(appMessages["zh-CN"].consent)).toEqual(keys(appMessages.en.consent));
  });
});

describe("app layer", () => {
  it("renders pages in the browser's language and lets the cookie override it", async () => {
    const zh = await page("/login", { "accept-language": "zh-CN,zh;q=0.9" });
    expect(zh.html).toContain('<html lang="zh-CN">');
    expect(zh.html).toContain("发送登录验证码");
    expect(zh.html).toContain('<a href="/locale/en"');

    const en = await page("/login", { "accept-language": "zh-CN", cookie: "locale=en" });
    expect(en.html).toContain('<html lang="en">');
    expect(en.html).toContain("Email me a sign-in code");
  });

  it("inlines the viewer's browser strings, including each space type's", async () => {
    const { html } = await page("/login", { "accept-language": "zh-CN" });
    const json = html.match(/<script type="application\/json" id="i18n">(.*?)<\/script>/s)?.[1];
    const data = JSON.parse(json!) as { locale: string; strings: Record<string, string> };
    expect(data.locale).toBe("zh-CN");
    expect(data.strings["login.expiredCode"]).toBe("验证码已过期，请重新发送。");
    expect(data.strings["types.feeding.logTitle"]).toBe("记一笔");
    expect(data.strings["types.feeding.displayName"]).toBe("宝宝喂养记录");
  });

  it("switches language with a cookie and returns to the same-origin page", async () => {
    const res = await request("/locale/zh-CN", { headers: { referer: "http://localhost:8787/settings?x=1" }, redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/settings?x=1");
    expect(res.headers.get("set-cookie")).toMatch(/^locale=zh-CN; Path=\/; Max-Age=31536000; SameSite=Lax/);

    const withNext = await request("/locale/en?next=%2Fspaces%2Fabc", { redirect: "manual" });
    expect(withNext.headers.get("location")).toBe("/spaces/abc");
    const offsite = await request("/locale/en?next=%2F%2Fevil.example", { redirect: "manual" });
    expect(offsite.headers.get("location")).toBe("/spaces");

    const foreign = await request("/locale/en", { headers: { referer: "https://evil.example/phish" }, redirect: "manual" });
    expect(foreign.headers.get("location")).toBe("/");
    const unknown = await request("/locale/fr", { redirect: "manual" });
    expect(unknown.headers.get("set-cookie")).toBeNull();
  });

  it("localizes the space type name in the API and emails", async () => {
    const mom = await signUp("Mom");
    const types = await apiWith<{ types: { displayName: string }[] }>(mom, "GET", "/space-types", undefined, { "accept-language": "zh" });
    expect(types.body.types[0]!.displayName).toBe("宝宝喂养记录");

    expect(signInCodeEmail("a@example.com", "123456", "https://x/l", "zh-CN").subject).toBe("Agent Space 登录验证码：123456");
    expect(signInCodeEmail("a@example.com", "123456", "https://x/l", "en").text).toContain("expires in 10 minutes");
    const invite = invitationEmail("a@example.com", "妈妈", "小满", "https://x/i", "zh-CN");
    expect(invite.subject).toBe("妈妈 邀请你加入“小满”");
  });
});

describe("space layer", () => {
  it("defaults the space language to the creator's and writes shared text in it", async () => {
    const mom = await signUp("Mom");
    const created = await apiWith<{ id: string }>(mom, "POST", "/spaces", { type: "feeding", name: "Log", timezone: "Asia/Shanghai" }, { "accept-language": "zh-CN" });
    expect(created.status).toBe(201);
    const detail = await apiCall<{ space: { locale: string } }>(mom, "GET", `/spaces/${created.body.id}`);
    expect(detail.body.space.locale).toBe("zh-CN");

    await apiCall(mom, "POST", `/spaces/${created.body.id}/tools/log_sleep`, { input: { action: "start", at: "2026-01-01T01:00" } });
    await apiCall(mom, "POST", `/spaces/${created.body.id}/tools/log_sleep`, { input: { action: "end", at: "2026-01-01T02:30" } });
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${created.body.id}/activity`);
    expect(activity.body.items.at(-1)!.summary).toMatch(/睡了 1小时30分钟/);
  });

  it("lets admins change the space language; members cannot", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const invited = await apiCall<{ token: string }>(mom, "POST", `/spaces/${spaceId}/invitations`, { role: "member", displayName: "Dad" });
    const dad = await signUp("Dad");
    await apiCall(dad, "POST", `/invitations/${invited.body.token}/accept`, {});

    expect((await apiCall(dad, "PATCH", `/spaces/${spaceId}`, { locale: "en" })).status).toBe(403);
    expect((await apiCall(mom, "PATCH", `/spaces/${spaceId}`, { locale: "fr" })).status).toBe(400);
    expect((await apiCall(mom, "PATCH", `/spaces/${spaceId}`, { locale: "en" })).status).toBe(200);

    await apiCall(dad, "POST", `/spaces/${spaceId}/tools/log_diaper`, { input: { diaper: "wet", wetAmount: "small" } });
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.at(-1)!.summary).toMatch(/^Dad logged a diaper: wet \(small\) at \d\d:\d\d$/);
  });

  it("migration 0003 moves a legacy settings.locale onto the space row", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await appEnv.DB.prepare(`UPDATE space SET locale = 'zh-CN', settings = json_set(settings, '$.locale', 'en') WHERE id = ?`).bind(spaceId).run();

    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0003_"))!;
    // Replay the data steps (the ALTER already ran when the test database was migrated).
    for (const query of migration.queries.filter((q) => /^\s*UPDATE/im.test(q))) await appEnv.DB.prepare(query).run();

    const row = await appEnv.DB.prepare("SELECT locale, settings FROM space WHERE id = ?").bind(spaceId).first<{ locale: string; settings: string }>();
    expect(row!.locale).toBe("en");
    expect(JSON.parse(row!.settings)).not.toHaveProperty("locale");
  });
});
