import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import type { Env } from "../src/env";
import type { AuthService, AuthUser, ProductService } from "../src/platform/auth-service";
import { listConnections, revokeConnection } from "../src/platform/connections";
import { product } from "../src/product-rpc";
import { appEnv, BASE, createAppSpace, createFeedingSpace, signUp } from "./helpers";

const rpc = (exports as unknown as { ProductRpc: ProductService }).ProductRpc;
const client = { clientId: "client-1", clientName: "Claude" };

/** Set by the OAuth provider on a real request; no grants of our own here. */
const OAUTH_PROVIDER = { listUserGrants: async () => ({ items: [] }) } as unknown as Env["OAUTH_PROVIDER"];

/** This app's environment with auth bound, knowing these users. */
function withAuth(users: AuthUser[] = [], revokeGrants: AuthService["revokeGrants"] = async () => {}): Env {
  const unused = async () => {
    throw new Error("not used here");
  };
  return { ...appEnv, AUTH: { getUser: async (id) => users.find((u) => u.id === id) ?? null, revokeGrants, validateToken: unused, getOrCreateUser: unused, listGrantReferences: unused } };
}

const authUser = (email = `new-${crypto.randomUUID()}@example.com`): AuthUser => ({
  id: crypto.randomUUID(),
  email,
  name: "New",
  image: null,
  emailVerified: true,
  createdAt: 1_790_000_000,
});

const credits = (userId: string) => appEnv.DB.prepare("SELECT count(*) n FROM credit_grant WHERE user_id = ?").bind(userId).first<{ n: number }>();

describe("ProductRpc", () => {
  it("offers only the user's own spaces, by id and name", async () => {
    const [mom, other] = [await signUp("Mom"), await signUp("Other")];
    const id = await createAppSpace(mom, "Lunch");
    await createAppSpace(other, "Private");
    expect(await rpc.listConsentSpaces(mom.id)).toEqual([{ id, name: "Lunch" }]);
    expect(await rpc.listConsentSpaces("nobody")).toEqual([]);
  });

  it("creates a connection that is listed only once activated", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const created = (await rpc.createConnection({ userId: mom.id, ...client, spaceId }))!;
    expect(created.props).toEqual({ userId: mom.id, connectionId: created.reference, clientName: "Claude", spaceId });
    expect(await listConnections(appEnv, mom.id)).toEqual([]);

    await rpc.activateConnection({ userId: mom.id, reference: created.reference });
    await rpc.activateConnection({ userId: mom.id, reference: created.reference });
    expect(await listConnections(appEnv, mom.id)).toMatchObject([{ id: created.reference, clientName: "Claude", spaceId }]);
  });

  it("refuses a space the user is not in", async () => {
    const [mom, stranger] = [await signUp("Mom"), await signUp("Stranger")];
    const spaceId = await createFeedingSpace(mom);
    expect(await rpc.createConnection({ userId: stranger.id, ...client, spaceId })).toBeNull();
  });

  it("does not activate a connection that is someone else's or revoked", async () => {
    const [mom, stranger] = [await signUp("Mom"), await signUp("Stranger")];
    const { reference } = (await product.createConnection(appEnv, { userId: mom.id, ...client, spaceId: null }))!;
    await expect(product.activateConnection(appEnv, { userId: stranger.id, reference })).rejects.toThrow("not found or revoked");
    await revokeConnection({ ...appEnv, OAUTH_PROVIDER }, mom.id, reference);
    await expect(product.activateConnection(appEnv, { userId: mom.id, reference })).rejects.toThrow("not found or revoked");
  });
});

describe("users from auth", () => {
  it("adds someone who is new here, once, with auth's id and the starter credit", async () => {
    const known = authUser();
    const env = withAuth([known]);
    await product.createConnection(env, { userId: known.id, ...client, spaceId: null });
    await product.createConnection(env, { userId: known.id, ...client, spaceId: null });
    expect(await appEnv.DB.prepare("SELECT email, email_verified, created_at FROM user WHERE id = ?").bind(known.id).first()).toEqual({
      email: known.email,
      email_verified: 1,
      created_at: known.createdAt,
    });
    expect((await credits(known.id))!.n).toBe(1);
  });

  it("never acts for the account that has the same email under another id", async () => {
    const mom = await signUp("Mom");
    const known = authUser(mom.email);
    await expect(product.createConnection(withAuth([known]), { userId: known.id, ...client, spaceId: null })).rejects.toThrow("different user");
    expect(await listConnections(appEnv, mom.id)).toEqual([]);
    expect((await credits(known.id))!.n).toBe(0);
  });

  it("refuses an unknown user, with or without auth", async () => {
    for (const env of [appEnv, withAuth()]) {
      await expect(product.createConnection(env, { userId: "nobody", ...client, spaceId: null })).rejects.toThrow("unknown");
    }
  });
});

describe("revoking a connection", () => {
  it("also revokes the grant at auth, and stands when auth fails", async () => {
    const mom = await signUp("Mom");
    const calls: unknown[] = [];
    const env = withAuth([], async (input) => {
      calls.push(input);
      throw new Error("auth is down");
    });
    const { reference } = (await product.createConnection(env, { userId: mom.id, ...client, spaceId: null }))!;
    await product.activateConnection(env, { userId: mom.id, reference });
    await revokeConnection(env, mom.id, reference);
    expect(calls).toEqual([{ userId: mom.id, resource: `${BASE}/mcp`, reference }]);
    expect(await listConnections(appEnv, mom.id)).toEqual([]);
  });
});
