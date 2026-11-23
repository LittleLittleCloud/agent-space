import { afterEach, describe, expect, it, vi } from "vitest";

import { invitationEmail, signInCodeEmail } from "../src/email";
import { BASE, request } from "./helpers";

const newEmail = () => `code-${crypto.randomUUID()}@example.com`;

/** Asks for a code the way the login page does and reads it from the logged email. */
async function sendCode(email: string, headers: Record<string, string> = {}) {
  const log = vi.spyOn(console, "log");
  const res = await request("/api/auth/email-otp/send-verification-otp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, ...headers },
    body: JSON.stringify({ email, type: "sign-in" }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const printed = log.mock.calls.map((c) => String(c[0])).find((line) => line.startsWith(`[email] to=${email}`));
  log.mockRestore();
  expect(printed, "the sign-in email was not sent").toBeDefined();
  const code = printed!.match(/^ {4}(\d{6})$/m)?.[1];
  const link = printed!.match(/^https?:\/\/\S+\/login\/code\?\S+$/m)?.[0];
  expect(code).toMatch(/^\d{6}$/);
  return { code: code!, link: new URL(link!), text: printed! };
}

async function signIn(email: string, otp: string) {
  return request("/api/auth/sign-in/email-otp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, otp }),
  });
}

afterEach(() => vi.restoreAllMocks());

describe("sign-in with an emailed code", () => {
  it("signs in where the code is typed, creating the account on first use", async () => {
    const email = newEmail();
    const { code } = await sendCode(email);
    const res = await signIn(email, code);
    expect(res.status, await res.clone().text()).toBe(200);
    const cookie = res.headers.get("set-cookie")!.split(";", 1)[0]!;
    const spaces = await request("/spaces", { headers: { cookie }, redirect: "manual" });
    expect(spaces.status).toBe(200);
  });

  it("works once, and refuses wrong codes with a code the page can explain", async () => {
    const email = newEmail();
    const { code } = await sendCode(email);
    const wrong = code === "000000" ? "111111" : "000000";
    const bad = await signIn(email, wrong);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "INVALID_OTP" });

    expect((await signIn(email, code)).status).toBe(200);
    expect((await signIn(email, code)).status).toBe(400);
  });

  it("locks the code after three wrong tries", async () => {
    const email = newEmail();
    const { code } = await sendCode(email);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) await signIn(email, wrong);
    const locked = await signIn(email, code);
    expect(locked.status).not.toBe(200);
    expect(await locked.json()).toMatchObject({ code: "TOO_MANY_ATTEMPTS" });
  });

  it("puts the code in the subject and a link that keeps where sign-in was headed", async () => {
    const email = newEmail();
    const next = "/authorize?response_type=code&client_id=abc&state=xyz";
    const { code, link, text } = await sendCode(email, { "x-sign-in-next": next, "accept-language": "zh-CN" });
    expect(text).toContain(`subject=Agent Space 登录验证码：${code}`);
    expect(link.pathname).toBe("/login/code");
    expect(link.searchParams.get("email")).toBe(email);
    expect(link.searchParams.get("code")).toBe(code);
    expect(link.searchParams.get("next")).toBe(next);

    const offsite = await sendCode(newEmail(), { "x-sign-in-next": "//evil.example/x" });
    expect(offsite.link.searchParams.get("next")).toBe("/spaces");
  });

  it("opening the email's link only shows a button: a preload or link scanner can't use the code up", async () => {
    const email = newEmail();
    const { code, link } = await sendCode(email, { "x-sign-in-next": "/settings" });
    const page = await request(link.pathname + link.search, { headers: { "accept-language": "en" } });
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    const html = await page.text();
    expect(html).toContain('data-form="confirm-code"');
    expect(html).toContain(`data-code="${code}"`);
    expect(html).toContain('data-next="/settings"');
    expect(html).toContain(`Sign in as ${email} in this browser?`);

    // Fetching it again (a preload, then the real visit) leaves the code usable.
    await request(link.pathname + link.search);
    expect((await signIn(email, code)).status).toBe(200);
  });

  it("explains an incomplete link instead of failing silently", async () => {
    const html = await (await request("/login/code?email=a%40b.c&code=12", { headers: { "accept-language": "en" } })).text();
    expect(html).toContain("This sign-in link is incomplete");
    expect(html).not.toContain('data-form="confirm-code"');
  });

  it("the login page asks for an email, then a code", async () => {
    const html = await (await request("/login?next=%2Fsettings", { headers: { "accept-language": "en" } })).text();
    expect(html).toContain('data-form="send-code" data-next="/settings"');
    expect(html).toContain('autocomplete="one-time-code"');
    expect(html).not.toContain("magic-link");
  });

  it("the old magic-link endpoint is gone", async () => {
    const res = await request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email: newEmail() }),
    });
    expect(res.status).toBe(404);
  });
});

describe("email templates", () => {
  it("renders the sign-in code email in both languages, escaped", () => {
    const en = signInCodeEmail("a@example.com", "123456", "https://x.test/login/code?email=a&code=123456&next=/a", "en");
    expect(en.subject).toBe("123456 is your Agent Space sign-in code");
    expect(en.text).toContain("    123456");
    expect(en.html).toContain('<html lang="en">');
    expect(en.html).toContain(">123456</span>");
    expect(en.html).toContain('href="https://x.test/login/code?email=a&#38;code=123456&#38;next=/a"');

    const zh = signInCodeEmail("a@example.com", "654321", "https://x.test/l", "zh-CN");
    expect(zh.subject).toBe("Agent Space 登录验证码：654321");
    expect(zh.html).toContain("你的登录验证码");
  });

  it("renders the invitation with a button and escapes names", () => {
    const invite = invitationEmail("a@example.com", "<b>Mom</b>", "小满", "https://x.test/i", "zh-CN");
    expect(invite.subject).toBe("<b>Mom</b> 邀请你加入“小满”");
    expect(invite.html).toContain("你收到一份邀请");
    expect(invite.html).toContain("&#60;b&#62;Mom&#60;/b&#62;");
    expect(invite.html).not.toContain("<b>Mom</b>");
    expect(invite.html).toContain('href="https://x.test/i"');
  });
});
