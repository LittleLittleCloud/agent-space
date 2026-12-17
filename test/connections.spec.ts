import { afterEach, describe, expect, it, vi } from "vitest";

import { addMember, apiCall, appEnv, appWith, createFeedingSpace, request, runTool, signUp, type TestUser } from "./helpers";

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

describe("connections: signing in to a service", () => {
  afterEach(() => vi.restoreAllMocks());

  const TOKEN_URL = "https://oauth2.googleapis.com/token";
  const SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
  const idToken = (email: string) => `x.${btoa(JSON.stringify({ email })).replace(/=+$/, "")}.y`;
  const SEND_CODE = `
export const send = {
  description: "Send mail",
  hosts: ["gmail.googleapis.com"],
  async run(_, ctx) {
    const res = await ctx.fetch("${SEND}", { method: "POST", headers: { authorization: "Bearer " + ctx.secret("gmail") }, body: "{}" });
    return res.status;
  },
};`;

  /** Google's token endpoint and the Gmail API. `refresh` decides how refreshes go. */
  function google(refresh: () => Response) {
    const grants: URLSearchParams[] = [];
    const asked = internet({
      [TOKEN_URL]: () => {
        throw new Error("unused");
      },
      [SEND]: () => new Response("sent"),
    });
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (String(url) !== TOKEN_URL) return real(url, init);
      const form = new URLSearchParams(String(init?.body));
      grants.push(form);
      if (form.get("grant_type") === "authorization_code") {
        return Response.json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "openid email gmail.send", id_token: idToken("me@example.com") });
      }
      return refresh();
    });
    return { grants, asked };
  }

  async function signInGmail(user: TestUser, body: Record<string, unknown> = { connector: "google", name: "gmail" }) {
    const started = await apiCall<any>(user, "POST", "/service-connections/oauth/start", body);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const url = new URL(started.body.url);
    const back = await request(`/connections/oauth/callback?code=the-code&state=${url.searchParams.get("state")}`, { headers: { cookie: user.cookie }, redirect: "manual" });
    return { url, back };
  }

  it("signs in with PKCE, keeps the tokens encrypted and labels the account", async () => {
    const { grants } = google(() => Response.json({ access_token: "access-2", expires_in: 3600 }));
    const user = await signUp("Mailer");
    expect((await apiCall<any>(user, "GET", "/service-connections/connectors")).body.connectors.map((c: any) => c.id)).toEqual(["google"]);
    const { url, back } = await signInGmail(user);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.send openid email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/settings?connected=gmail#connections");
    expect(grants[0]!.get("code_verifier")).toMatch(/^[\w-]{40,}$/);
    expect(grants[0]!.get("client_secret")).toBe("test-google-secret");

    const [connection] = (await apiCall<any>(user, "GET", "/service-connections")).body.connections;
    expect(connection).toMatchObject({ name: "gmail", connector: "google", auth: "oauth", hosts: ["gmail.googleapis.com"], account: "me@example.com", status: "ok" });
    const row = await appEnv.DB.prepare("SELECT secret FROM user_connection WHERE id = ?").bind(connection.id).first<{ secret: string }>();
    expect(row!.secret).not.toMatch(/access-1|refresh-1/);

    // A state works once, and only for who started it.
    const replay = await request(`/connections/oauth/callback?code=x&state=${url.searchParams.get("state")}`, { headers: { cookie: user.cookie }, redirect: "manual" });
    expect(replay.headers.get("location")).toMatch(/connect_error=This%20sign-in%20expired/);
    const other = await signUp("Other");
    const started = await apiCall<any>(user, "POST", "/service-connections/oauth/start", { connector: "google", name: "gmail-2" });
    const state = new URL(started.body.url).searchParams.get("state");
    const stolen = await request(`/connections/oauth/callback?code=x&state=${state}`, { headers: { cookie: other.cookie }, redirect: "manual" });
    expect(stolen.headers.get("location")).toMatch(/connect_error=/);
    expect((await apiCall<any>(other, "GET", "/service-connections")).body.connections).toEqual([]);

    expect((await apiCall(user, "POST", "/service-connections/oauth/start", { connector: "cloudflare" })).status).toBe(503);
  });

  it("refreshes an expiring token once, even for runs at the same time", async () => {
    let refreshes = 0;
    const { grants, asked } = google(() => {
      refreshes++;
      return Response.json({ access_token: `access-r${refreshes}`, refresh_token: `refresh-r${refreshes}`, expires_in: 3600 });
    });
    const { owner, spaceId } = await appWith(SEND_CODE);
    await signInGmail(owner);
    const [connection] = (await apiCall<any>(owner, "GET", "/service-connections")).body.connections;
    await allow(owner, spaceId, [connection.id]);

    expect((await call(owner, spaceId, "send")).body.result.result).toBe(200);
    expect(asked.at(-1)!.headers.get("authorization")).toBe("Bearer access-1");

    // About to expire: the next runs renew it, one of them only.
    await appEnv.DB.prepare("UPDATE user_connection SET expires_at = ? WHERE id = ?").bind(Date.now() + 10_000, connection.id).run();
    const runs = await Promise.all([call(owner, spaceId, "send"), call(owner, spaceId, "send"), call(owner, spaceId, "send")]);
    expect(runs.map((r) => r.body.result?.result)).toEqual([200, 200, 200]);
    expect(refreshes).toBe(1);
    expect(grants.at(-1)!.get("refresh_token")).toBe("refresh-1");
    expect(asked.at(-1)!.headers.get("authorization")).toBe("Bearer access-r1");

    // The rotated refresh token is the one used next time.
    await appEnv.DB.prepare("UPDATE user_connection SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, connection.id).run();
    expect((await call(owner, spaceId, "send")).body.result.result).toBe(200);
    expect(grants.at(-1)!.get("refresh_token")).toBe("refresh-r1");
  });

  it("marks the connection to reconnect when the service refuses, until the user signs in again", async () => {
    let refuse = true;
    google(() => (refuse ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: "access-2", expires_in: 3600 })));
    const { owner, spaceId } = await appWith(SEND_CODE);
    await signInGmail(owner);
    const [connection] = (await apiCall<any>(owner, "GET", "/service-connections")).body.connections;
    await allow(owner, spaceId, [connection.id]);
    await appEnv.DB.prepare("UPDATE user_connection SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, connection.id).run();

    expect((await call(owner, spaceId, "send")).body.error.message).toMatch(/gmail needs to be connected again \(invalid_grant\)/);
    expect((await apiCall<any>(owner, "GET", "/service-connections")).body.connections[0].status).toBe("reconnect");
    expect((await call(owner, spaceId, "send")).body.error.message).toMatch(/needs to be connected again/);

    // Signing in again keeps the name and the apps that use it.
    refuse = false;
    const { back } = await signInGmail(owner, { connector: "", connectionId: connection.id });
    expect(back.headers.get("location")).toBe("/settings?connected=gmail#connections");
    const [again] = (await apiCall<any>(owner, "GET", "/service-connections")).body.connections;
    expect(again).toMatchObject({ id: connection.id, status: "ok" });
    expect((await call(owner, spaceId, "send")).body.result.result).toBe(200);
  });
});
