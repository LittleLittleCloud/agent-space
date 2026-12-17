import { afterEach, describe, expect, it, vi } from "vitest";

import { addMember, apiCall, appEnv, appWith, createFeedingSpace, runTool, signUp, type TestUser } from "./helpers";

/** The outside world: URL → response. Records what was asked of it. */
function internet(replies: Record<string, (request: { headers: Headers }) => Response>) {
  const asked: { url: string; headers: Headers }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers);
    asked.push({ url: String(url), headers });
    const reply = replies[String(url)];
    if (!reply) throw new Error("unexpected request");
    return reply({ headers });
  });
  return asked;
}

const KEY = "cf-test-key-0123456789";
const addKey = (user: TestUser, body: Record<string, unknown>) => apiCall<any>(user, "POST", "/service-connections", body);
const allow = (user: TestUser, spaceId: string, ids: string[]) => apiCall<any>(user, "PUT", `/spaces/${spaceId}/service-connections`, { ids });
const call = (user: TestUser, spaceId: string, action: string, args?: unknown) => runTool(user, spaceId, "call_action", { action, ...(args ? { args } : {}) });

/** An app whose actions send `secret` to the hosts they list; the owner has a cf-main key, allowed. */
async function appWithKey(code: string) {
  const app = await appWith(code);
  const added = await addKey(app.owner, { name: "cf-main", hosts: ["api.cloudflare.com"], account: "acme", secret: KEY });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  expect((await allow(app.owner, app.spaceId, [added.body.connection.id])).status).toBe(200);
  return { ...app, connectionId: added.body.connection.id as string };
}

const ACTIONS = `
export const zones = {
  description: "List zones",
  hosts: ["api.cloudflare.com", "cdn.cloudflare.com"],
  input: { type: "object", properties: { url: { type: "string" }, name: { type: "string" }, where: { type: "string" } } },
  async run({ url = "https://api.cloudflare.com/client/v4/zones", name = "cf-main", where = "header" }, ctx) {
    const token = ctx.secret(name);
    const init = where === "header" ? { headers: { authorization: "Bearer " + token } } : { method: "POST", body: token };
    const res = await ctx.fetch(where === "url" ? url + "?t=" + token : url, init);
    return { status: res.status, body: await res.text(), echoed: res.headers.get("x-echo") };
  },
};
export const keep = { description: "Keep the placeholder", async run(_, ctx) { await ctx.state.set("token", ctx.secret("cf-main")); } };
export const reuse = {
  description: "Send a placeholder from an earlier run",
  hosts: ["api.cloudflare.com"],
  async run(_, ctx) { await ctx.fetch("https://api.cloudflare.com/client/v4/zones", { headers: { authorization: "Bearer " + (await ctx.state.get("token")) } }); },
};
`;

describe("connections", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps a pasted key encrypted and never shows it again", async () => {
    const user = await signUp("Keys");
    const added = await addKey(user, { name: "cf-main", hosts: ["API.cloudflare.com", "api.cloudflare.com"], secret: KEY });
    expect(added.status).toBe(201);
    expect(added.body.connection).toMatchObject({ name: "cf-main", connector: "custom", auth: "api_key", hosts: ["api.cloudflare.com"], status: "ok" });
    expect(JSON.stringify(added.body)).not.toContain(KEY);

    const listed = await apiCall<any>(user, "GET", "/service-connections");
    expect(listed.body.connections).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(KEY);
    const row = await appEnv.DB.prepare("SELECT secret FROM user_connection WHERE id = ?").bind(added.body.connection.id).first<{ secret: string }>();
    expect(row!.secret).toMatch(/^v1\./);
    expect(row!.secret).not.toContain(KEY);

    expect((await addKey(user, { name: "cf-main", hosts: ["api.cloudflare.com"], secret: "x" })).status).toBe(409);
    for (const bad of [
      { name: "Bad Name", hosts: ["api.cloudflare.com"], secret: "x" },
      { name: "ok", hosts: ["localhost"], secret: "x" },
      { name: "ok", hosts: ["https://api.cloudflare.com"], secret: "x" },
      { name: "ok", hosts: [], secret: "x" },
      { name: "ok", hosts: ["api.cloudflare.com"], secret: "a\r\nx-evil: 1" },
    ]) {
      expect((await addKey(user, bad)).status, JSON.stringify(bad)).toBe(400);
    }

    // Someone else's connection is not found, not removable.
    const other = await signUp("Other");
    expect((await apiCall(other, "DELETE", `/service-connections/${added.body.connection.id}`)).status).toBe(404);
    expect((await apiCall(other, "PUT", `/service-connections/${added.body.connection.id}/secret`, { secret: "y" })).status).toBe(404);

    const replaced = await apiCall<any>(user, "PUT", `/service-connections/${added.body.connection.id}/secret`, { secret: "new-key-value" });
    expect(replaced.status).toBe(200);
    expect((await apiCall(user, "DELETE", `/service-connections/${added.body.connection.id}`)).status).toBe(200);
    expect((await apiCall<any>(user, "GET", "/service-connections")).body.connections).toEqual([]);
  });

  it("lets only the owner choose an app's connections, from their own", async () => {
    const { owner, spaceId, connectionId } = await appWithKey(ACTIONS);
    expect((await apiCall<any>(owner, "GET", `/spaces/${spaceId}/service-connections`)).body).toMatchObject({ allowed: [connectionId] });

    const admin = await addMember(owner, spaceId, "admin", "Admin");
    expect((await apiCall(admin, "GET", `/spaces/${spaceId}/service-connections`)).status).toBe(403);
    expect((await allow(admin, spaceId, [])).status).toBe(403);
    const adminKey = await addKey(admin, { name: "theirs", hosts: ["api.cloudflare.com"], secret: "z" });
    expect((await allow(owner, spaceId, [adminKey.body.connection.id])).status).toBe(404);

    const feeding = await createFeedingSpace(owner);
    expect((await allow(owner, feeding, [connectionId])).status).toBe(400);

    // The owner's agent sees what the code may use, never the secret; nobody else reads the code.
    const read = await runTool(owner, spaceId, "read_app_file", { path: "actions.js" });
    expect(read.body.result.connections).toEqual([{ name: "cf-main", connector: "custom", hosts: ["api.cloudflare.com"], account: "acme", scopes: null, status: "ok" }]);
    expect(JSON.stringify(read.body)).not.toContain(KEY);

    // A new owner did not choose them: the list starts empty.
    expect((await apiCall(owner, "POST", `/spaces/${spaceId}/transfer`, { userId: admin.id })).status).toBe(200);
    expect((await apiCall<any>(admin, "GET", `/spaces/${spaceId}/service-connections`)).body.allowed).toEqual([]);
  });

  it("puts the secret in a header for the connection's hosts only, and never hands it back", async () => {
    const { owner, spaceId } = await appWithKey(ACTIONS);
    const member = await addMember(owner, spaceId, "member", "Member");
    const asked = internet({
      // Echoes the header back, as some error responses do.
      "https://api.cloudflare.com/client/v4/zones": ({ headers }) => new Response(`you sent ${headers.get("authorization")}`, { headers: { "x-echo": headers.get("authorization")! } }),
      "https://api.cloudflare.com/moved": () => new Response(null, { status: 302, headers: { location: "https://cdn.cloudflare.com/x" } }),
      "https://cdn.cloudflare.com/x": () => new Response("elsewhere"),
    });

    // A member runs it: the action's minRole decides, and the owner's key is used.
    const ok = await call(member, spaceId, "zones");
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(asked[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    const result = ok.body.result.result;
    expect(result.body).toMatch(/^you sent Bearer \{\{secret:cf-main:[\w-]+\}\}$/);
    expect(result.echoed).not.toContain(KEY);

    // Followed to another declared host, the secret stays behind.
    expect((await call(owner, spaceId, "zones", { url: "https://api.cloudflare.com/moved" })).body.result.result.body).toBe("elsewhere");
    expect(asked.at(-1)!.headers.has("authorization")).toBe(false);

    const before = asked.length;
    const error = async (args: Record<string, string>) => (await call(owner, spaceId, "zones", args)).body.error.message as string;
    expect(await error({ url: "https://cdn.cloudflare.com/x" })).toMatch(/only sent to api\.cloudflare\.com, not cdn\.cloudflare\.com/);
    expect(await error({ name: "nope" })).toMatch(/ctx\.secret: "nope" is not a connection this app may use \(it may use: cf-main\)/);
    expect(await error({ where: "body" })).toMatch(/only be used in a request header/);
    expect(await error({ where: "url" })).toMatch(/only be used in a request header/);

    // A placeholder kept from an earlier run is worth nothing.
    expect((await call(owner, spaceId, "keep")).status).toBe(200);
    expect((await call(owner, spaceId, "reuse")).body.error.message).toMatch(/not from this run/);
    expect(asked.length).toBe(before);
  });

  it("stops working when the connection is removed or no longer allowed", async () => {
    const { owner, spaceId, connectionId } = await appWithKey(ACTIONS);
    internet({ "https://api.cloudflare.com/client/v4/zones": () => new Response("ok") });
    expect((await call(owner, spaceId, "zones")).status).toBe(200);
    await allow(owner, spaceId, []);
    expect((await call(owner, spaceId, "zones")).body.error.message).toMatch(/not a connection this app may use\. The owner/);
    await allow(owner, spaceId, [connectionId]);
    await apiCall(owner, "DELETE", `/service-connections/${connectionId}`);
    expect((await call(owner, spaceId, "zones")).body.error.message).toMatch(/not a connection this app may use/);
  });
});
