import { describe, expect, it } from "vitest";

import { PhoneUseCase } from "../src/sites/machine/phone";
import { BASE, request } from "./helpers";

describe("machine site's phone use case", () => {
  it.each([["en", "Sign in with OAuth"], ["zh-CN", "OAuth 登录"]] as const)("shows the setup in %s", async (locale, signIn) => {
    const html = String(await PhoneUseCase({ locale }));
    expect(html).toContain(`${BASE}/mcp`);
    expect(html).toContain("/connector/install.sh");
    expect(html).toContain("msc share ~/repos/my-site --write");
    expect(html).toContain(signIn);
  });

  it("is served by the machine site only", async () => {
    expect((await request("/use-cases/phone")).status).toBe(404);
  });
});
