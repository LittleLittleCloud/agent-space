import { describe, expect, it } from "vitest";

import {
  apiCall,
  approveConsent,
  BASE,
  connectAgentTokens,
  createFeedingSpace,
  REDIRECT_URI,
  refreshTokens,
  registerClient,
  rpc,
  signUp,
  startAuthorization,
} from "./helpers";

describe("OAuth refresh and resource indicators", () => {
  it("refreshes a space-limited connection whatever resource the client sends", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const spaceUrl = `${BASE}/mcp/spaces/${spaceId}`;
    let tokens = await connectAgentTokens(mom, spaceId, "Meta AI");

    for (const resource of [undefined, `${BASE}/mcp`, spaceUrl]) {
      const refreshed = await refreshTokens(tokens, resource);
      expect(refreshed.status, `${resource}: ${await refreshed.clone().text()}`).toBe(200);
      const body = await refreshed.json<{ access_token: string; refresh_token: string; resource: string }>();
      expect(body.resource).toBe(`${BASE}/mcp`);
      expect((await rpc(body.access_token, `/mcp/spaces/${spaceId}`, "tools/list")).status).toBe(200);
      // Still limited to its space after refresh.
      expect((await rpc(body.access_token, "/mcp", "tools/list")).status).toBe(403);
      tokens = { ...tokens, ...body };
    }
  });

  it("accepts a space MCP URL as the resource at authorize and token, preselecting that space", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const spaceUrl = `${BASE}/mcp/spaces/${spaceId}`;
    const clientId = await registerClient("Claude");
    const { consent } = await startAuthorization(mom, clientId, spaceUrl);
    const html = await consent.clone().text();
    expect(html).toMatch(new RegExp(`value="${spaceId}"[^>]*checked`));

    const tokens = await connectAgentTokens(mom, spaceId, "Claude", spaceUrl);
    expect((await rpc(tokens.access_token, `/mcp/spaces/${spaceId}`, "tools/list")).status).toBe(200);
  });

  it("sends an unknown resource back to the client as invalid_target instead of failing with 500", async () => {
    const mom = await signUp("Mom");
    const clientId = await registerClient("Claude");
    const { consent } = await startAuthorization(mom, clientId, "https://feed.littlelittlecloud.com/mcp");
    expect(consent.status).toBe(302);
    const location = new URL(consent.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(REDIRECT_URI);
    expect(location.searchParams.get("error")).toBe("invalid_target");
  });
});

describe("connection list", () => {
  it("lists a connection only once its authorization code was exchanged", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);

    // An approved consent the client never redeems (e.g. its callback failed and it retried).
    const abandonedClient = await registerClient("Meta AI");
    const { consent } = await startAuthorization(mom, abandonedClient);
    await approveConsent(mom, consent, spaceId);
    expect((await apiCall<{ connections: unknown[] }>(mom, "GET", "/connections")).body.connections).toEqual([]);

    await connectAgentTokens(mom, spaceId, "Meta AI");
    const listed = (await apiCall<{ connections: { clientName: string; lastUsedAt: string | null }[] }>(mom, "GET", "/connections")).body.connections;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ clientName: "Meta AI" });
    expect(listed[0]!.lastUsedAt).toBeTruthy();
  });
});
