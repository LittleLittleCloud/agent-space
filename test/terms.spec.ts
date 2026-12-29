import { describe, expect, it } from "vitest";

import { TERMS, TERMS_UPDATED } from "../src/terms";
import { request } from "./helpers";

describe("terms", () => {
  it("are public, in the viewer's language, and linked from the footer", async () => {
    const en = await request("/terms", { headers: { "accept-language": "en" } });
    expect(en.status).toBe(200);
    const enHtml = await en.text();
    expect(enHtml).toContain("<h1>Terms and refunds</h1>");
    expect(enHtml).toContain(TERMS_UPDATED);
    expect(enHtml).toContain('id="refunds"');
    expect(enHtml).toContain('<a href="/terms">Terms</a>');

    const zhHtml = await (await request("/zh/terms")).text();
    expect(zhHtml).toContain("<h1>服务条款与退款</h1>");
    expect(zhHtml).toContain('<a href="/zh/terms">条款与退款</a>');
  });

  it("have the same sections in both languages", () => {
    const shape = (locale: "en" | "zh-CN") => TERMS[locale].sections.map((s) => [s.id, s.paragraphs.length]);
    expect(shape("zh-CN")).toEqual(shape("en"));
  });
});
