import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../src/env";
import worker from "../src/index";
import type { AuthService, AuthUser, ConnectionCreated, ValidatedToken } from "../src/platform/auth-service";
import { product } from "../src/product-rpc";
import { countStatements, rewriteStatements, TEXT_COLUMNS } from "../scripts/rewrite-user-id-sql.mjs";
import { apiCall, appEnv, BASE, connectAgent, createAppSpace, signUp } from "./helpers";

const ISSUER = "https://auth.test";

/** Stands in for auth: hands out tokens for connections, and one id per email. */
function fakeAuth() {
  const tokens = new Map<string, ConnectionCreated["props"]>();
  const users = new Map<string, AuthUser>();
  const auth: AuthService = {
    async validateToken<Props>(resource: string, token: string) {
      const props = tokens.get(token);
      if (!props || resource !== `${BASE}/mcp`) return null;
      return { props, audience: resource, expiresAt: 4_102_444_800, scope: ["spaces"], userId: props.userId, clientId: "client-1" } as ValidatedToken<Props>;
    },
    getUser: async (id) => [...users.values()].find((u) => u.id === id) ?? null,
    async getOrCreateUser({ email, name }) {
      const known = users.get(email) ?? { id: crypto.randomUUID(), email, name, image: null, emailVerified: true, createdAt: 1_790_000_000 };
      users.set(email, known);
      return known;
    },
    async revokeGrants({ reference }) {
      for (const [token, props] of tokens) if (props.connectionId === reference) tokens.delete(token);
    },
    listGrantReferences: async ({ userId }) => [...tokens.values()].filter((p) => p.userId === userId).map((p) => p.connectionId),
  };
  return { auth, tokens, users };
}

async function send(env: Env, path: string, init?: RequestInit) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`${BASE}${path}`, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const listTools = (env: Env, token: string | null, path = "/mcp") =>
  send(env, path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

const post = (env: Env, path: string, body: unknown) =>
  send(env, path, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify(body) });

function setup() {
  const fake = fakeAuth();
  const env: Env = { ...appEnv, AUTH: fake.auth, AUTH_ISSUER: ISSUER };
  /** What auth does after the user approved and the client redeemed its code. */
  const connect = async (userId: string, spaceId: string | null) => {
    const created = (await product.createConnection(env, { userId, clientId: "client-1", clientName: "Claude", spaceId }))!;
    await product.activateConnection(env, { userId, reference: created.reference });
    const token = crypto.randomUUID();
    fake.tokens.set(token, created.props);
    return { token, id: created.reference };
  };
  return { ...fake, env, connect };
}

afterEach(() => vi.restoreAllMocks());

describe("MCP with auth bound", () => {
  it("sends clients to auth", async () => {
    const { env } = setup();
    const res = await listTools(env, null);
    expect(res.status).toBe(401);
    const metadata = new URL(/resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1]!);
    expect(await (await send(env, metadata.pathname)).json()).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [ISSUER] });
  });

  it("accepts auth's tokens, keeping a connection to its one space", async () => {
    const { env, connect } = setup();
    const mom = await signUp("Mom");
    const spaceId = await createAppSpace(mom);
    const all = await connect(mom.id, null);
    expect((await listTools(env, all.token)).status).toBe(200);
    const one = await connect(mom.id, spaceId);
    expect((await listTools(env, one.token, `/mcp/spaces/${spaceId}`)).status).toBe(200);
    expect((await listTools(env, one.token)).status).toBe(403);
  });

  it("names a space's own address as the resource, so auth can preselect the space", async () => {
    const { env } = setup();
    const res = await listTools(env, null, "/mcp/spaces/space-1");
    expect(res.status).toBe(401);
    const metadata = new URL(/resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1]!);
    expect(metadata.pathname).toBe("/.well-known/oauth-protected-resource/mcp/spaces/space-1");
    expect(await (await send(env, metadata.pathname)).json()).toMatchObject({ resource: `${BASE}/mcp/spaces/space-1`, authorization_servers: [ISSUER] });
    expect(await (await send(env, "/.well-known/oauth-protected-resource/mcp")).json()).toMatchObject({ resource: `${BASE}/mcp` });
  });

  it("stops listing a connection whose grant is gone at auth", async () => {
    const { env, auth, connect, tokens } = setup();
    const mom = await signUp("Mom");
    const [kept, ended, fresh] = [await connect(mom.id, null), await connect(mom.id, null), await connect(mom.id, null)];
    const old = Date.now() - 60 * 60 * 1000;
    for (const { id } of [kept, ended]) await env.DB.prepare("UPDATE agent_connection SET created_at = ? WHERE id = ?").bind(old, id).run();
    tokens.delete(ended.token);
    // Too new for auth's list to be trusted about it.
    tokens.delete(fresh.token);
    const listed = async () => {
      const res = await send(env, "/api/connections", { headers: { cookie: mom.cookie } });
      return (await res.json<{ connections: { id: string }[] }>()).connections.map((c) => c.id).sort();
    };
    expect(await listed()).toEqual([kept.id, fresh.id].sort());

    vi.spyOn(console, "error").mockImplementation(() => {});
    auth.listGrantReferences = () => Promise.reject(new Error("auth is down"));
    expect(await listed()).toEqual([kept.id, ended.id, fresh.id].sort());
  });

  it("no longer accepts this app's own tokens, nor issues any", async () => {
    const { env } = setup();
    const token = await connectAgent(await signUp("Mom"), "root");
    expect((await listTools(appEnv, token)).status).toBe(200);
    expect((await listTools(env, token)).status).toBe(401);
    for (const path of ["/authorize", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token"]) {
      expect((await send(env, path)).status, path).toBe(404);
    }
    expect((await post(env, "/oauth/register", { redirect_uris: ["http://localhost/cb"] })).status).toBe(404);
  });

  it("ends access when the user disconnects the agent", async () => {
    const { env, connect, tokens } = setup();
    const mom = await signUp("Mom");
    const { token, id } = await connect(mom.id, null);
    const res = await send(env, `/api/connections/${id}`, { method: "DELETE", headers: { cookie: mom.cookie, "content-type": "application/json" }, body: "{}" });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(tokens.size).toBe(0);
    expect((await listTools(env, token)).status).toBe(401);
  });

  it("fails loudly when AUTH_ISSUER is missing", async () => {
    const { AUTH_ISSUER: _, ...env } = setup().env;
    await expect(listTools(env, null)).rejects.toThrow("AUTH_ISSUER");
  });
});

describe("web sign-in with auth bound", () => {
  it("creates new accounts under auth's id", async () => {
    const { env, users } = setup();
    const email = `code-${crypto.randomUUID()}@example.com`;
    const log = vi.spyOn(console, "log");
    expect((await post(env, "/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
    // Asking for a code proves nothing yet.
    expect(users.size).toBe(0);
    const otp = /^ {4}(\d{6})$/m.exec(log.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith(`[email] to=${email}`))!)![1]!;
    const res = await post(env, "/api/auth/sign-in/email-otp", { email, otp });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await res.json<{ user: { id: string } }>()).user.id).toBe(users.get(email)!.id);
  });

  it("has no passwords: those accounts exist before their email is proved", async () => {
    const { env, users } = setup();
    const res = await post(env, "/api/auth/sign-up/email", { name: "X", email: "x@example.com", password: "correct-horse-battery-staple" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(users.size).toBe(0);
    expect(await (await send(env, "/login")).text()).not.toContain('type="password"');
    expect(await (await send(appEnv, "/login")).text()).toContain('type="password"');
  });
});

describe("rewriting an account's id", () => {
  it("moves everything the account has to the new id, and nothing else", async () => {
    const [mom, other] = [await signUp("Mom"), await signUp("Other")];
    const spaceId = await createAppSpace(mom, "Lunch");
    await createAppSpace(other, "Private");
    const to = crypto.randomUUID();
    const columns = (await appEnv.DB.prepare(TEXT_COLUMNS).all<{ table: string; column: string }>()).results;
    const count = async (id: string) => {
      const found = await appEnv.DB.batch<{ place: string; n: number }>(countStatements(columns, id).map((s: string) => appEnv.DB.prepare(s)));
      return found.flatMap((r) => r.results).filter((r) => r.n > 0);
    };
    const [before, othersBefore] = [await count(mom.id), await count(other.id)];
    expect(before.map((r) => r.place)).toEqual(expect.arrayContaining(["user.id", "membership.user_id", "space.created_by", "credit_grant.id"]));

    await appEnv.DB.batch(rewriteStatements(columns, mom.id, to).map((s: string) => appEnv.DB.prepare(s)));
    expect(await count(mom.id)).toEqual([]);
    expect(await count(to)).toEqual(before);
    expect(await count(other.id)).toEqual(othersBefore);
    expect((await appEnv.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
    // Still signed in, and still the owner.
    const spaces = await apiCall<{ spaces: { id: string }[] }>(mom, "GET", "/spaces");
    expect(spaces.body.spaces.map((s) => s.id)).toEqual([spaceId]);
  });
});
