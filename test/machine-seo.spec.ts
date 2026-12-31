import { describe, expect, it } from "vitest";

import { FREE_MACHINE_LIMITS, PRO_LIMITS } from "../src/platform/plans";
import { MACHINE_PATHS } from "../src/seo";
import { AnyAgentPage } from "../src/sites/machine/any-agent";
import { ClientPage } from "../src/sites/machine/client";
import { CLIENTS } from "../src/sites/machine/client-messages";
import { ComparePage } from "../src/sites/machine/compare";
import { COMPARISONS } from "../src/sites/machine/compare-messages";
import { MachineHome } from "../src/sites/machine/home";
import { llmsTxt } from "../src/sites/machine/llms";
import { PricingPage } from "../src/sites/machine/pricing";
import { BASE, request } from "./helpers";

const jsonLd = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!) as Record<string, any>);

describe("machine site's public pages", () => {
  it.each(["en", "zh-CN"] as const)("front page names what people search for, in %s", async (locale) => {
    const html = String(await MachineHome({ locale }));
    expect(html).toMatch(/<title>[^<]*MCP/);
    expect(html).toMatch(/<meta name="description" content="[^"]*computer use/);
    for (const path of MACHINE_PATHS) expect(html, path).toContain(`href="${locale === "en" ? "" : "/zh"}${path}"`);
    expect(jsonLd(html).map((d) => d["@type"])).toEqual(["WebSite", "FAQPage", "SoftwareApplication"]);
  });

  it.each(["en", "zh-CN"] as const)("pricing shows the limits the site enforces, in %s", async (locale) => {
    const html = String(await PricingPage({ locale }));
    const text = html.replace(/,(?=\d{3})/g, "");
    for (const n of [FREE_MACHINE_LIMITS.machines, FREE_MACHINE_LIMITS.calls, PRO_LIMITS.machines]) expect(text).toMatch(new RegExp(`<td>[^<]*\\b${n}\\b`));
    const data = jsonLd(html);
    expect(data.map((d) => d["@type"])).toEqual(["FAQPage", "SoftwareApplication"]);
    expect(data[1]!.offers).toMatchObject({ price: "0", priceCurrency: "USD" });
  });

  it.each(["en", "zh-CN"] as const)("the any-agent guide has the install command and the MCP address, in %s", async (locale) => {
    const html = String(await AnyAgentPage({ locale }));
    expect(html).toContain("/connector/install.sh");
    expect(html).toContain(`claude mcp add --transport http machine-space ${BASE}/mcp`);
  });

  it.each(CLIENTS)("the %s guide has the install command and the MCP address in both languages", async (client) => {
    for (const locale of ["en", "zh-CN"] as const) {
      const html = String(await ClientPage({ client, locale }));
      expect(html).toContain("/connector/install.sh");
      expect(html).toContain(`${BASE}/mcp`);
      expect(html).not.toContain("{mcp}");
    }
  });

  it.each(COMPARISONS)("the %s comparison names its sources in both languages", async (id) => {
    for (const locale of ["en", "zh-CN"] as const) {
      const html = String(await ComparePage({ id, locale }));
      expect(html).toMatch(/<table[\s\S]*<li><a href="https:/);
    }
  });

  it("every client and comparison is in the sitemap's list", () => {
    expect(MACHINE_PATHS).toEqual(expect.arrayContaining([...CLIENTS.map((c) => `/use-cases/${c}`), ...COMPARISONS.map((id) => `/compare/${id}`)]));
  });

  it("llms.txt links the site's pages and has the MCP address", () => {
    const text = llmsTxt();
    expect(text).toContain(`${BASE}/mcp`);
    for (const path of MACHINE_PATHS) expect(text).toContain(`(${BASE}${path})`);
  });

  it("are served by the machine site only", async () => {
    for (const path of [...MACHINE_PATHS, "/llms.txt"]) expect((await request(path)).status, path).toBe(404);
  });
});
