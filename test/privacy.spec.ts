import { describe, expect, it } from "vitest";

import { PRIVACY, PRIVACY_UPDATED } from "../src/privacy";
import { request } from "./helpers";

describe("privacy policy", () => {
  it("is public, in the viewer's language, and linked from the footer", async () => {
    const en = await request("/privacy", { headers: { "accept-language": "en" } });
    expect(en.status).toBe(200);
    const enHtml = await en.text();
    expect(enHtml).toContain("<h1>Privacy policy</h1>");
    expect(enHtml).toContain(PRIVACY_UPDATED);
    expect(enHtml).toContain('<a href="/privacy">Privacy</a>');

    const zhHtml = await (await request("/privacy", { headers: { "accept-language": "zh-CN" } })).text();
    expect(zhHtml).toContain("<h1>隐私政策</h1>");
    expect(zhHtml).toContain('<a href="/privacy">隐私政策</a>');
  });

  it("has the same sections in both languages", () => {
    expect(PRIVACY["zh-CN"].sections.map((s) => s.paragraphs.length)).toEqual(PRIVACY.en.sections.map((s) => s.paragraphs.length));
  });
});
