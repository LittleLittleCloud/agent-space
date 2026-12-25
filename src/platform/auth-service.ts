/**
 * The calls between this app and the shared sign-in service ("auth"), over Service Bindings.
 * A copy of the service's own definitions: change them there first, then here.
 *
 * A deployment that binds AUTH leaves MCP authorization to it: auth shows the consent page (asking
 * ProductRpc in src/product-rpc.ts), issues the tokens and checks them. The web pages still sign
 * people in here (src/auth.ts), under the ids auth gives out. Without AUTH this app does it all.
 */

/** A valid access token. */
export type ValidatedToken<Props> = {
  props: Props;
  /** The resource the token is bound to. */
  audience: string;
  /** Unix seconds. */
  expiresAt: number;
  scope: string[];
  userId: string;
  clientId: string;
};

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
  /** null when the token is not valid for `resource`. Throws when auth does not know `resource`. */
  validateToken<Props>(resource: string, token: string): Promise<ValidatedToken<Props> | null>;
  getUser(userId: string): Promise<AuthUser | null>;
  /** The user with this email, created when there is none. Only for an address its owner has proved. */
  getOrCreateUser(input: { email: string; name: string }): Promise<AuthUser>;
  /** Revoke the user's grants on `resource` that carry `reference`. Succeeds when there are none left. */
  revokeGrants(input: { userId: string; resource: string; reference: string }): Promise<void>;
  /** The references of the user's grants on `resource` that still exist. New ones can take a minute to appear. */
  listGrantReferences(input: { userId: string; resource: string }): Promise<string[]>;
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
