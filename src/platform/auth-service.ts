/**
 * The calls between this app and the shared sign-in service ("auth"), over Service Bindings.
 * A copy of the service's own definitions: change them there first, then here.
 *
 * Not in use yet: no deployment binds AUTH, and nothing binds ProductRpc (src/product-rpc.ts).
 * Sign-in and OAuth are still the ones in src/auth.ts and src/oauth.ts.
 */

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  image: string | null;
  emailVerified: boolean;
  /** Unix seconds. */
  createdAt: number;
};

/** Implemented by auth. Only the methods used here. */
export interface AuthService {
  getUser(userId: string): Promise<AuthUser | null>;
  /** Revoke the user's grants on `resource` that carry `reference`. Succeeds when there are none left. */
  revokeGrants(input: { userId: string; resource: string; reference: string }): Promise<void>;
}

/** A space the user can choose on the consent page. */
export type ConsentSpace = { id: string; name: string };

export type ConnectionCreated = {
  /** Stored in the grant and handed back with every validated token. auth does not read them. */
  props: { userId: string; connectionId: string; clientName: string; spaceId: string | null };
  /** Our name for this connection (its id), to revoke its grant by. */
  reference: string;
};

/** Implemented here, called by auth. */
export interface ProductService {
  listConsentSpaces(userId: string): Promise<ConsentSpace[]>;
  /** null when the user may not use `spaceId`. The connection stays hidden until activateConnection. */
  createConnection(input: { userId: string; clientId: string; clientName: string; spaceId: string | null }): Promise<ConnectionCreated | null>;
  /** The client redeemed its authorization code. Safe to call again; throws when the connection is not live. */
  activateConnection(input: { userId: string; reference: string }): Promise<void>;
  deleteUser(userId: string): Promise<void>;
}
