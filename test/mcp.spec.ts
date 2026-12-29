import { describe, expect, it } from "vitest";
import * as z from "zod/v4";

import { addMember, apiCall, callTool, connectAgent, createAppSpace, createFeedingSpace, listTools, request, rpc, signUp } from "./helpers";
import { ROOT_SPACE_TYPES, spaceTypes } from "../src/spaces/registry";

describe("MCP endpoints", () => {
  it("challenges unauthenticated requests with OAuth metadata", async () => {
    const response = await request("/mcp", { method: "POST" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
    const metadata = await (await request("/.well-known/oauth-protected-resource/mcp")).json<{ resource: string; scopes_supported: string[] }>();
    expect(metadata.resource).toBe("http://localhost:8787/mcp");
    expect(metadata.scopes_supported).toContain("spaces");
  });

  it("root MCP exposes platform tools plus prefixed tools of the root types; space MCP exposes unprefixed tools of any type", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await createAppSpace(mom);
    const rootToken = await connectAgent(mom, "root", "Claude");
    const rootTools = (await listTools(rootToken, "/mcp")).map((t) => t.name);
    expect(rootTools).toEqual(expect.arrayContaining(["list_spaces", "set_default_space", "get_space", "get_activity", "app_list_actions", "app_call_action", "app_write_app_file"]));
    expect(rootTools.filter((name) => /^(feeding|ledger|machine)_/.test(name))).toEqual([]);
    // 6 platform tools plus the app tools, whatever other spaces the user has.
    expect(rootTools).toHaveLength(6 + spaceTypes.get("app")!.tools.length);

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

  // The Claude directory lists these two: their descriptions say what a tool does, the guide says how to work with it.
  it("describes App Space's and Baby Log's tools without directions to the model or to other tools", () => {
    for (const type of [spaceTypes.get("app")!, spaceTypes.get("feeding")!]) {
      const names = [...type.tools.map((t) => t.name), "get_space", "list_spaces", "get_activity", "create_space", "call_space_tool"];
      for (const tool of type.tools) {
        const text = JSON.stringify([tool.description, z.toJSONSchema(z.object(tool.input), { io: "input", unrepresentable: "any" })]);
        const named = names.filter((name) => name.includes("_") && name !== tool.name && new RegExp(`\\b${name}\\b`).test(text));
        expect(named, tool.name).toEqual([]);
        expect(text, tool.name).not.toMatch(/\b(read (it|the stored entry) back|call (this|it)|use it|give (it to )?the user|you cannot|never judge|prefer)\b/i);
      }
    }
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

    // Mom's root connection reaches this feeding space through the space's own URL.
    const path = `/mcp/spaces/${spaceId}`;
    const summary = await callTool(momClaude, path, "summarize", {});
    expect(summary.value.feeds).toMatchObject({ count: 1, total: "120 ml" });
    expect(summary.value.lastFeed.ago).toBe("0 min");

    const activity = await callTool(momClaude, path, "get_activity", { sinceSeq: 0 });
    expect(activity.value.items).toEqual([expect.objectContaining({ actor: "爸爸", via: "ChatGPT", tool: "log_feed", action: "create" })]);
    expect(activity.value.items[0].summary).toContain("爸爸 记录喂奶：配方奶 120 ml");
    const cursor = activity.value.cursor as number;
    expect((await callTool(momClaude, path, "get_activity", { sinceSeq: cursor })).value.items).toEqual([]);
  });

  it("resolves the target space: explicit → default → only one → ask", async () => {
    const mom = await signUp("Mom");
    const first = await createAppSpace(mom, "Chores");
    // A space the root endpoint does not serve is no candidate.
    await createFeedingSpace(mom);
    const token = await connectAgent(mom, "root");

    const onlyOne = await callTool(token, "/mcp", "app_list_actions", {});
    expect(onlyOne.value.space.id).toBe(first);
    expect((await callTool(token, "/mcp", "get_space")).value.space.id).toBe(first);

    const second = await createAppSpace(mom, "Groceries");
    const ambiguous = await callTool(token, "/mcp", "app_list_actions", {});
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.value.error.code).toBe("space_required");
    expect(ambiguous.value.error.candidates).toHaveLength(2);
    expect((await callTool(token, "/mcp", "get_space")).value.error.candidates).toHaveLength(2);

    const explicit = await callTool(token, "/mcp", "app_list_actions", { spaceId: second });
    expect(explicit.value.space.id).toBe(second);

    expect((await callTool(token, "/mcp", "set_default_space", { spaceId: second })).value.defaultSpace.id).toBe(second);
    const defaulted = await callTool(token, "/mcp", "app_list_actions", {});
    expect(defaulted.value.space.id).toBe(second);
    const spaces = (await callTool(token, "/mcp", "list_spaces")).value.spaces as { id: string; isDefault: boolean }[];
    expect(spaces.find((s) => s.id === second)?.isDefault).toBe(true);
  });

  it("creates a space of every root type and uses it without reconnecting", async () => {
    const owner = await signUp("Sam");
    const token = await connectAgent(owner, "root");
    const names = (await listTools(token, "/mcp")).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["create_space", "call_space_tool"]));

    // Nothing to take the time zone from yet.
    const noZone = await callTool(token, "/mcp", "create_space", { type: "app", name: "Lunch", locale: "en" });
    expect(noZone.value.error).toMatchObject({ code: "invalid_input", message: expect.stringContaining("time zone") });

    const rootTypes = [...spaceTypes].filter(([type]) => ROOT_SPACE_TYPES.has(type));
    expect(rootTypes.map(([type]) => type)).toEqual(["app"]);
    for (const [type, { tools }] of rootTypes) {
      const made = await callTool(token, "/mcp", "create_space", { type, name: `My ${type}`, locale: "en", timezone: "Asia/Shanghai" });
      expect(made.isError, JSON.stringify(made.value)).toBe(false);
      expect(made.value).toMatchObject({ space: { type, timezone: "Asia/Shanghai", locale: "en" }, you: { displayName: "Sam", role: "owner" } });
      expect(made.value.tools.map((t: { name: string }) => t.name)).toEqual(tools.map((t) => t.name));
      expect(made.value.tools.every((t: { inputSchema: { type: string } }) => t.inputSchema.type === "object")).toBe(true);
    }

    const made = await callTool(token, "/mcp", "create_space", { type: "app", name: "Lunch", locale: "en" });
    const spaceId = made.value.space.id as string;
    expect(made.value.url).toBe(`http://localhost:8787/spaces/${spaceId}`);
    const published = await callTool(token, "/mcp", "call_space_tool", {
      spaceId,
      tool: "write_app_file",
      args: { path: "actions.js", content: 'export const hi = { description: "Say hi", async run(_, ctx) { return ctx.viewer.name; } };' },
    });
    expect(published.isError, JSON.stringify(published.value)).toBe(false);
    expect((await callTool(token, "/mcp", "call_space_tool", { spaceId, tool: "app_call_action", args: { action: "hi" } })).value.result).toBe("Sam");

    // A retry finds the space instead of making another.
    const again = await callTool(token, "/mcp", "create_space", { type: "app", name: "Lunch", locale: "en" });
    expect(again.value.error).toMatchObject({ code: "conflict", spaceId });
    expect((await callTool(token, "/mcp", "list_spaces")).value.spaces).toHaveLength(rootTypes.length + 1);

    // The other types are made on the web, not here.
    const refused = await rpc(token, "/mcp", "tools/call", { name: "create_space", arguments: { type: "feeding", name: "Baby", locale: "en" } });
    const body = await refused.json<{ result: { isError: boolean; content: { text: string }[] } }>();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain('expected "app"');
  });

  it("keeps call_space_tool inside the user's root-type spaces, roles and schemas, and off space addresses", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createAppSpace(owner);
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const stranger = await signUp("Stranger");
    const call = async (who: typeof owner, tool: string, args: Record<string, unknown>, target = spaceId) =>
      (await callTool(await connectAgent(who, "root"), "/mcp", "call_space_tool", { spaceId: target, tool, args })).value;

    expect((await call(stranger, "list_actions", {})).error.code).toBe("not_found");
    expect((await call(viewer, "write_app_file", { path: "actions.js", content: "" })).error.code).toBe("forbidden");
    expect((await call(viewer, "list_actions", {})).error).toBeUndefined();
    expect((await call(owner, "write_app_file", { path: 42 })).error.code).toBe("invalid_input");
    expect((await call(owner, "nope", {})).error.message).toContain("list_actions");

    // A feeding space is refused here, with the address that serves it.
    const feeding = await createFeedingSpace(owner);
    const refused = (await call(owner, "summarize", {}, feeding)).error;
    expect(refused).toMatchObject({ code: "forbidden", mcpUrl: `http://localhost:8787/mcp/spaces/${feeding}` });

    const rootToken = await connectAgent(owner, "root");
    const names = (await listTools(rootToken, `/mcp/spaces/${spaceId}`)).map((t) => t.name);
    expect(names).not.toContain("create_space");
    expect(names).not.toContain("call_space_tool");
  });

  it("points root agents to the own URL of spaces it does not serve", async () => {
    const mom = await signUp("Mom");
    const feeding = await createFeedingSpace(mom);
    const app = await createAppSpace(mom);
    const token = await connectAgent(mom, "root", "Claude");
    const mcpUrl = `http://localhost:8787/mcp/spaces/${feeding}`;

    const spaces = (await callTool(token, "/mcp", "list_spaces")).value.spaces as { id: string; servedHere?: boolean; mcpUrl?: string }[];
    expect(spaces.find((s) => s.id === feeding)).toMatchObject({ servedHere: false, mcpUrl });
    expect(spaces.find((s) => s.id === app)).not.toHaveProperty("mcpUrl");

    for (const tool of ["get_space", "get_activity"]) {
      const refused = await callTool(token, "/mcp", tool, { spaceId: feeding });
      expect(refused.isError, tool).toBe(true);
      expect(refused.value.error, tool).toMatchObject({ code: "forbidden", mcpUrl });
    }
    // The web app offers the root address only where it serves the space.
    const mcpOf = async (id: string) => (await apiCall<{ mcp: { space: string; root: string | null } }>(mom, "GET", `/spaces/${id}`)).body.mcp;
    expect(await mcpOf(feeding)).toEqual({ space: mcpUrl, root: null });
    expect(await mcpOf(app)).toEqual({ space: `http://localhost:8787/mcp/spaces/${app}`, root: "http://localhost:8787/mcp" });

    // The space's own URL serves it to the same connection.
    expect((await callTool(token, mcpUrl.replace("http://localhost:8787", ""), "summarize", {})).isError).toBe(false);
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
    const spaceId = await createAppSpace(mom);
    const nanny = await addMember(mom, spaceId, "member", "Nanny");
    const rootToken = await connectAgent(nanny, "root", "Claude");
    const spaceToken = await connectAgent(nanny, spaceId, "ChatGPT");
    expect((await callTool(rootToken, "/mcp", "app_list_actions", {})).isError).toBe(false);

    expect((await apiCall(mom, "DELETE", `/spaces/${spaceId}/members/${nanny.id}`)).status).toBe(200);
    // The root connection survives, but the space is gone from it: no app tools, no access.
    expect((await listTools(rootToken, "/mcp")).map((t) => t.name)).not.toContain("app_list_actions");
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
