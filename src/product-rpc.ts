import { WorkerEntrypoint } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import { createDb } from "./db/client";
import { user } from "./db/schema";
import type { Env } from "./env";
import type { ConnectionCreated, ConsentSpace, ProductService } from "./platform/auth-service";
import { grantStarterCredit } from "./platform/billing";
import { activateConnection, checkConnection, createConnection } from "./platform/connections";
import { listSpacesForUser } from "./platform/spaces";

/**
 * Makes sure someone who signed in at auth has a row here: spaces, connections and activity
 * refer to it. Same id as in auth, and the same starter credit as signing up here.
 */
export async function ensureLocalUser(env: Env, userId: string) {
  const db = createDb(env);
  const find = () => db.select({ id: user.id }).from(user).where(eq(user.id, userId)).get();
  if (await find()) return;
  const known = await env.AUTH?.getUser(userId);
  if (!known) throw new Error(`user ${userId} is unknown here and in auth`);
  await db
    .insert(user)
    .values({
      id: known.id,
      name: known.name,
      email: known.email,
      emailVerified: known.emailVerified,
      image: known.image,
      createdAt: new Date(known.createdAt * 1000),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
  // Nothing inserted and still no such id: the email belongs to another id here. Never act for
  // that account; its id has to be rewritten to auth's first.
  if (!(await find())) throw new Error(`user ${userId} has the email of a different user here`);
  await grantStarterCredit(env, userId);
}

export const product = {
  async listConsentSpaces(env: Env, userId: string): Promise<ConsentSpace[]> {
    return (await listSpacesForUser(env, userId)).map(({ id, name }) => ({ id, name }));
  },

  async createConnection(env: Env, input: Parameters<ProductService["createConnection"]>[0]): Promise<ConnectionCreated | null> {
    const { userId, clientId, spaceId } = input;
    if (spaceId !== null && !(await listSpacesForUser(env, userId)).some((s) => s.id === spaceId)) return null;
    await ensureLocalUser(env, userId);
    const clientName = input.clientName.slice(0, 80);
    const connectionId = await createConnection(env, { userId, clientId, clientName, spaceId });
    return { props: { userId, connectionId, clientName, spaceId }, reference: connectionId };
  },

  async activateConnection(env: Env, input: { userId: string; reference: string }): Promise<void> {
    const connection = { userId: input.userId, connectionId: input.reference };
    await activateConnection(env, connection);
    // auth issues no token when this throws: a client must not hold access its user can't see.
    if (!(await checkConnection(env, connection))) throw new Error("connection not found or revoked");
  },
};

/**
 * What auth calls, over a Service Binding that names this entrypoint. It has no `fetch`, so
 * nothing here is reachable from the internet.
 */
export class ProductRpc extends WorkerEntrypoint<Env> implements ProductService {
  listConsentSpaces(userId: string) {
    return product.listConsentSpaces(this.env, userId);
  }

  createConnection(input: Parameters<ProductService["createConnection"]>[0]) {
    return product.createConnection(this.env, input);
  }

  activateConnection(input: { userId: string; reference: string }) {
    return product.activateConnection(this.env, input);
  }

  /** Fails on purpose until it exists: auth deletes its own user only after every product succeeded. */
  async deleteUser(): Promise<void> {
    throw new Error("deleting a user is not supported yet");
  }
}
