import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import worker from "../src/index";
import { appEnv, BASE } from "./helpers";

async function requestAs(environment: string, path: string, body: unknown) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { ...appEnv, APP_ENVIRONMENT: environment },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

describe("email + password sign-in", () => {
  const email = () => `pw-${crypto.randomUUID()}@example.com`;
  const password = "correct-horse-battery-staple";

  it("is available outside production", async () => {
    const response = await requestAs("preview", "/api/auth/sign-up/email", { name: "P", email: email(), password });
    expect(response.status).toBe(200);
  });

  it("is disabled in production: sign-up and sign-in are refused", async () => {
    const signUp = await requestAs("production", "/api/auth/sign-up/email", { name: "P", email: email(), password });
    expect(signUp.status).not.toBe(200);
    expect(signUp.headers.get("set-cookie")).toBeNull();

    const signIn = await requestAs("production", "/api/auth/sign-in/email", { email: email(), password });
    expect(signIn.status).not.toBe(200);
    expect(signIn.headers.get("set-cookie")).toBeNull();
  });
});
