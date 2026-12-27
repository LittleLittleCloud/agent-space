import { describe, expect, it } from "vitest";

import { KelivoUseCase } from "../src/sites/machine/kelivo";
import { BASE, request } from "./helpers";

describe("machine site's Kelivo use case", () => {
  it.each([["en", "Sign in with OAuth"], ["zh-CN", "OAuth 登录"]] as const)("shows the setup in %s", async (locale, signIn) => {
    const html = String(await KelivoUseCase({ locale }));
    expect(html).toContain(`${BASE}/mcp`);
    expect(html).toContain("/connector/install.sh");
    expect(html).toContain("msc share ~/repos/my-site --write");
    expect(html).toContain(signIn);
  });

  it("is served by the machine site only", async () => {
    expect((await request("/use-cases/kelivo")).status).toBe(404);
  });
});
