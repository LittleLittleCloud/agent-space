import { describe, expect, it } from "vitest";

import { addMember, apiCall, appEnv, authorizeAgent, callTool, connectAgent, createFeedingSpace, listTools, refreshAgent, registerClient, request, rpc, signUp } from "./helpers";

describe("MCP endpoints", () => {
  it("challenges unauthenticated requests with OAuth metadata", async () => {
    const response = await request("/mcp", { method: "POST" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
    const metadata = await (await request("/.well-known/oauth-protected-resource/mcp")).json<{ resource: string; scopes_supported: string[] }>();
    expect(metadata.resource).toBe("http://localhost:8787/mcp");
    expect(metadata.scopes_supported).toContain("spaces");
  });

  it("root MCP exposes platform tools plus prefixed type tools; space MCP exposes unprefixed tools", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const rootToken = await connectAgent(mom, "root", "Claude");
    const rootTools = (await listTools(rootToken, "/mcp")).map((t) => t.name);
    expect(rootTools).toEqual(expect.arrayContaining(["list_spaces", "set_default_space", "get_space", "get_activity", "feeding_log_feed", "feeding_summarize", "feeding_undo_last"]));

    const spaceToken = await connectAgent(mom, spaceId, "ChatGPT");
    const spaceTools = await listTools(spaceToken, `/mcp/spaces/${spaceId}`);
    const names = spaceTools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_space", "get_activity", "log_feed", "summarize"]));
    expect(names).not.toContain("list_spaces");
    expect(spaceTools.find((t) => t.name === "summarize")?.annotations?.readOnlyHint).toBe(true);
    expect(spaceTools.find((t) => t.name === "delete_event")?.annotations?.destructiveHint).toBe(true);

    // A root token also works on a space URL; a space token only on its own.
    expect((await rpc(rootToken, `/mcp/spaces/${spaceId}`, "tools/list")).status).toBe(200);
    expect((await rpc(spaceToken, "/mcp", "tools/list")).status).toBe(403);
    const other = await createFeedingSpace(mom, "第二个");
    expect((await rpc(spaceToken, `/mcp/spaces/${other}`, "tools/list")).status).toBe(403);
  });

  it("shares one log across family members' different agents", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const momClaude = await connectAgent(mom, "root", "Claude");
    const dadChatGpt = await connectAgent(dad, spaceId, "ChatGPT");

    const context = await callTool(dadChatGpt, `/mcp/spaces/${spaceId}`, "get_space");
    expect(context.value.you).toEqual({ displayName: "爸爸", role: "member" });
    expect(context.value.guide).toContain("log_feed");

    const logged = await callTool(dadChatGpt, `/mcp/spaces/${spaceId}`, "log_feed", { method: "bottle_formula", amount: 120 });
    expect(logged.isError).toBe(false);
    expect(logged.value.event).toMatchObject({ kind: "feed", amount: "120 ml", recordedBy: "爸爸", recordedVia: "ChatGPT" });
    expect(logged.value.space).toEqual({ id: spaceId, name: "小满的喂养记录" });

    const summary = await callTool(momClaude, "/mcp", "feeding_summarize", {});
    expect(summary.value.feeds).toMatchObject({ count: 1, total: "120 ml" });
    expect(summary.value.lastFeed.ago).toBe("0 min");

    const activity = await callTool(momClaude, "/mcp", "get_activity", { sinceSeq: 0 });
    expect(activity.value.items).toEqual([expect.objectContaining({ actor: "爸爸", via: "ChatGPT", tool: "log_feed", action: "create" })]);
    expect(activity.value.items[0].summary).toContain("爸爸 记录喂奶：配方奶 120 ml");
    const cursor = activity.value.cursor as number;
    expect((await callTool(momClaude, "/mcp", "get_activity", { sinceSeq: cursor })).value.items).toEqual([]);
  });

  it("resolves the target space: explicit → default → only one → ask", async () => {
    const mom = await signUp("Mom");
    const first = await createFeedingSpace(mom, "老大");
    const token = await connectAgent(mom, "root");

    const onlyOne = await callTool(token, "/mcp", "feeding_log_diaper", { diaper: "wet" });
    expect(onlyOne.value.space.id).toBe(first);

    const second = await createFeedingSpace(mom, "老二");
    const ambiguous = await callTool(token, "/mcp", "feeding_log_diaper", { diaper: "wet" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.value.error.code).toBe("space_required");
    expect(ambiguous.value.error.candidates).toHaveLength(2);

    const explicit = await callTool(token, "/mcp", "feeding_log_diaper", { diaper: "dirty", spaceId: second });
    expect(explicit.value.space.id).toBe(second);

    expect((await callTool(token, "/mcp", "set_default_space", { spaceId: second })).value.defaultSpace.id).toBe(second);
    const defaulted = await callTool(token, "/mcp", "feeding_summarize", {});
    expect(defaulted.value.space.id).toBe(second);
    const spaces = (await callTool(token, "/mcp", "list_spaces")).value.spaces as { id: string; isDefault: boolean }[];
    expect(spaces.find((s) => s.id === second)?.isDefault).toBe(true);
  });

  it("is idempotent per clientRequestId", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const token = await connectAgent(mom, spaceId);
    const args = { method: "breast_left", durationMin: 15, clientRequestId: "req-1" };
    const first = await callTool(token, `/mcp/spaces/${spaceId}`, "log_feed", args);
    const retry = await callTool(token, `/mcp/spaces/${spaceId}`, "log_feed", args);
    expect(retry.value.replayed).toBe(true);
    expect(retry.value.event.id).toBe(first.value.event.id);
    const listed = await callTool(token, `/mcp/spaces/${spaceId}`, "list_events", {});
    expect(listed.value.events).toHaveLength(1);
    const reused = await callTool(token, `/mcp/spaces/${spaceId}`, "log_diaper", { diaper: "wet", clientRequestId: "req-1" });
    expect(reused.value.error.code).toBe("conflict");
  });

  it("enforces roles: viewers read, members edit their own, admins edit anyone's", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const doctor = await addMember(mom, spaceId, "viewer", "医生");
    const path = `/mcp/spaces/${spaceId}`;
    const [momT, dadT, docT] = await Promise.all([connectAgent(mom, spaceId), connectAgent(dad, spaceId), connectAgent(doctor, spaceId)]);

    const denied = await callTool(docT, path, "log_feed", { method: "solid" });
    expect(denied.value.error.code).toBe("forbidden");
    expect((await callTool(docT, path, "summarize", {})).isError).toBe(false);

    const dadEntry = (await callTool(dadT, path, "log_feed", { method: "bottle_formula", amount: 90 })).value.event.id as string;
    const momEntry = (await callTool(momT, path, "log_diaper", { diaper: "wet" })).value.event.id as string;

    expect((await callTool(dadT, path, "update_event", { eventId: momEntry, diaper: "both" })).value.error.code).toBe("forbidden");
    expect((await callTool(dadT, path, "update_event", { eventId: dadEntry, amount: 100 })).value.event.amount).toBe("100 ml");
    const corrected = await callTool(momT, path, "update_event", { eventId: dadEntry, method: "bottle_breastmilk" });
    expect(corrected.value.event.method).toBe("bottle_breastmilk");
    expect((await callTool(momT, path, "update_event", { eventId: dadEntry, diaper: "wet" })).value.error.code).toBe("invalid_input");
  });

  it("undo_last walks back through the caller's own changes", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const path = `/mcp/spaces/${spaceId}`;
    const token = await connectAgent(mom, spaceId);
    const feed = (await callTool(token, path, "log_feed", { method: "bottle_formula", amount: 120 })).value.event.id as string;
    await callTool(token, path, "update_event", { eventId: feed, amount: 150 });

    const undoEdit = await callTool(token, path, "undo_last");
    expect(undoEdit.value.event.amount).toBe("120 ml");
    const undoCreate = await callTool(token, path, "undo_last");
    expect(undoCreate.value.event.deleted).toBe(true);
    expect((await callTool(token, path, "list_events", {})).value.events).toHaveLength(0);
    expect((await callTool(token, path, "undo_last")).value.error.code).toBe("nothing_to_undo");
  });

  it("cuts off removed members' agents and revoked connections immediately", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const nanny = await addMember(mom, spaceId, "member", "阿姨");
    const rootToken = await connectAgent(nanny, "root", "Claude");
    const spaceToken = await connectAgent(nanny, spaceId, "ChatGPT");
    expect((await callTool(rootToken, "/mcp", "feeding_log_diaper", { diaper: "wet" })).isError).toBe(false);

    expect((await apiCall(mom, "DELETE", `/spaces/${spaceId}/members/${nanny.id}`)).status).toBe(200);
    // The root connection survives, but the space is gone from it: no feeding tools, no access.
    expect((await listTools(rootToken, "/mcp")).map((t) => t.name)).not.toContain("feeding_log_diaper");
    const after = await callTool(rootToken, "/mcp", "get_space", { spaceId });
    expect(after.value.error.code).toBe("not_found");
    expect((await rpc(spaceToken, `/mcp/spaces/${spaceId}`, "tools/list")).status).toBe(401);

    const momToken = await connectAgent(mom, "root", "Claude");
    const connections = await apiCall<{ connections: { id: string }[] }>(mom, "GET", "/connections");
    expect(connections.body.connections).toHaveLength(1);
    expect((await apiCall(mom, "DELETE", `/connections/${connections.body.connections[0]!.id}`)).status).toBe(200);
    expect((await rpc(momToken, "/mcp", "tools/list")).status).toBe(401);
  });
});

describe("agent tokens", () => {
  it("refreshes, rotating the refresh token", async () => {
    const mom = await signUp("Mom");
    await createFeedingSpace(mom);
    const first = await authorizeAgent(mom, "root", await registerClient("Claude"));
    const refreshed = await refreshAgent(first.clientId, first.refresh_token);
    expect(refreshed.status, await refreshed.clone().text()).toBe(200);
    const next = await refreshed.json<{ access_token: string; refresh_token: string }>();
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect((await listTools(next.access_token, "/mcp")).map((t) => t.name)).toContain("feeding_log_feed");

    const again = await refreshAgent(first.clientId, next.refresh_token);
    expect(again.status, await again.clone().text()).toBe(200);
  });

  it("keeps earlier connections of the same client working when it connects again", async () => {
    // Claude identifies itself with one client metadata URL for every user, so a person's
    // second Claude connection (another space, or another device) is the same OAuth client.
    const mom = await signUp("Mom");
    const first = await createFeedingSpace(mom, "老大");
    const second = await createFeedingSpace(mom, "老二");
    const clientId = await registerClient("Claude");
    const a = await authorizeAgent(mom, first, clientId);
    const b = await authorizeAgent(mom, second, clientId);

    expect((await rpc(a.access_token, `/mcp/spaces/${first}`, "tools/list")).status).toBe(200);
    expect((await rpc(b.access_token, `/mcp/spaces/${second}`, "tools/list")).status).toBe(200);
    const refreshed = await refreshAgent(clientId, a.refresh_token);
    expect(refreshed.status, await refreshed.clone().text()).toBe(200);
    const { access_token } = await refreshed.json<{ access_token: string }>();
    expect((await rpc(access_token, `/mcp/spaces/${first}`, "tools/list")).status).toBe(200);

    const connections = await apiCall<{ connections: { spaceId: string }[] }>(mom, "GET", "/connections");
    expect(connections.body.connections.map((c) => c.spaceId).sort()).toEqual([first, second].sort());
  });

  it("keeps a connection alive as long as the agent keeps refreshing", async () => {
    const mom = await signUp("Mom");
    const tokens = await authorizeAgent(mom, "root", await registerClient("Claude"));
    const [userId, grantId] = tokens.refresh_token.split(":");
    const key = `grant:${userId}:${grantId}`;
    // Pretend the connection was made long ago and is about to reach its lifetime.
    const grant = await appEnv.OAUTH_KV.get<{ expiresAt: number }>(key, "json");
    const now = Math.floor(Date.now() / 1000);
    await appEnv.OAUTH_KV.put(key, JSON.stringify({ ...grant, expiresAt: now + 3600 }));

    const refreshed = await refreshAgent(tokens.clientId, tokens.refresh_token);
    expect(refreshed.status, await refreshed.clone().text()).toBe(200);
    const after = await appEnv.OAUTH_KV.get<{ expiresAt: number }>(key, "json");
    expect(after!.expiresAt).toBeGreaterThanOrEqual(now + 29 * 24 * 3600);
  });

  it("refuses refresh once the connection is revoked", async () => {
    const mom = await signUp("Mom");
    const tokens = await authorizeAgent(mom, "root", await registerClient("Claude"));
    const connections = await apiCall<{ connections: { id: string }[] }>(mom, "GET", "/connections");
    expect((await apiCall(mom, "DELETE", `/connections/${connections.body.connections[0]!.id}`)).status).toBe(200);
    const refreshed = await refreshAgent(tokens.clientId, tokens.refresh_token);
    expect(refreshed.status).toBe(400);
    expect((await refreshed.json<{ error: string }>()).error).toBe("invalid_grant");
  });
});
