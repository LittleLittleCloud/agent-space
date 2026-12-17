import type { Env } from "../env";

/**
 * Services a user can sign in to from Settings → Connections (#129). An entry says how to sign
 * in and where its tokens may go; it defines no tools: apps call the service's API with
 * ctx.fetch and ctx.secret. A service without OAuth needs no entry: the user pastes an API key.
 * The OAuth client credentials are Worker secrets; without them the connector is not offered.
 */
export type Connector = {
  id: string;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Asked for unless the user names others. */
  scopes: string[];
  /** Always added: what refresh tokens and the account label need. */
  requiredScopes: string[];
  /** The only hosts its access token is sent to. */
  hosts: string[];
  /** Extra parameters on the authorize URL. */
  authorizeParams?: Record<string, string>;
  clientId: (env: Env) => string | undefined;
  clientSecret: (env: Env) => string | undefined;
  /** A non-secret label for the account, from the token response. */
  account?: (token: TokenResponse) => string | null;
};

export type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
};

/** The email in an ID token that came straight from the token endpoint over TLS: no signature check needed. */
function idTokenEmail(token: TokenResponse): string | null {
  const payload = token.id_token?.split(".")[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { email?: unknown };
    return typeof json.email === "string" ? json.email : null;
  } catch {
    return null;
  }
}

export const CONNECTORS: Connector[] = [
  {
    id: "cloudflare",
    name: "Cloudflare",
    authorizeUrl: "https://dash.cloudflare.com/oauth2/auth",
    tokenUrl: "https://dash.cloudflare.com/oauth2/token",
    // Endpoints from https://dash.cloudflare.com/.well-known/openid-configuration. Scope ids follow the
    // API token permission names ("account.read"); the client registered in the dashboard must allow them.
    // TODO(#129): check zone.read and analytics.read against GET /client/v4/oauth/scopes.
    scopes: ["account.read", "zone.read", "analytics.read"],
    requiredScopes: ["offline_access"],
    hosts: ["api.cloudflare.com"],
    clientId: (env) => env.CLOUDFLARE_OAUTH_CLIENT_ID,
    clientSecret: (env) => env.CLOUDFLARE_OAUTH_CLIENT_SECRET,
  },
  {
    id: "google",
    name: "Google (Gmail)",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/gmail.send"],
    requiredScopes: ["openid", "email"],
    hosts: ["gmail.googleapis.com"],
    // offline: a refresh token; consent: one every time, so reconnecting always gets a new one.
    authorizeParams: { access_type: "offline", prompt: "consent" },
    clientId: (env) => env.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: (env) => env.GOOGLE_OAUTH_CLIENT_SECRET,
    account: idTokenEmail,
  },
];

export const connectorById = (id: string) => CONNECTORS.find((c) => c.id === id);

/** The connectors this server has OAuth client credentials for. */
export const availableConnectors = (env: Env) => CONNECTORS.filter((c) => c.clientId(env) && c.clientSecret(env));
