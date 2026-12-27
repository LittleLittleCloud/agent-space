import { OAuthProvider, OAuthResourceServer, type OAuthProviderOptions, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";

import type { Env } from "./env";
import { handleMcpRequest } from "./mcp/server";
import { brandOf } from "./sites";
import type { AuthService } from "./platform/auth-service";
import { activateConnection, type McpAuthProps } from "./platform/connections";

export const MCP_SCOPE = "spaces";

const SPACE_PATH = /^\/mcp\/spaces\/([^/]+)$/;

/** Handles /mcp (root) and /mcp/spaces/:id after the provider verified the bearer token. */
const apiHandler = {
  async fetch(request: Request, env: Env, executionContext: ExecutionContext) {
    const ctx = executionContext as OAuthResourceContext<McpAuthProps>;
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    let spaceId: string | null = null;
    if (path !== "/mcp") {
      const match = SPACE_PATH.exec(path);
      if (!match) return Response.json({ error: { code: "not_found", message: "Unknown MCP endpoint" } }, { status: 404 });
      spaceId = decodeURIComponent(match[1]!);
    }
    if (!ctx.auth.scope.includes(MCP_SCOPE)) {
      return Response.json({ error: { code: "insufficient_scope", message: `${MCP_SCOPE} scope is required` } }, { status: 403 });
    }
    // A space-limited grant works only on its own space URL; a root grant works everywhere.
    if (ctx.props.spaceId && ctx.props.spaceId !== spaceId) {
      return Response.json(
        { error: { code: "space_mismatch", message: "This connection is limited to one space. Use that space's MCP URL." } },
        { status: 403 },
      );
    }
    return handleMcpRequest(env, request, ctx.props, spaceId);
  },
};

/**
 * Space MCP URLs (`<APP_URL>/mcp/spaces/<id>`) live under the one protected resource,
 * `<APP_URL>/mcp`. Clients that send their server URL as the RFC 8707 `resource` would
 * otherwise get `invalid_target`, so map it to the canonical resource. Space limits are
 * enforced from the grant's props, not the audience, so the token is no broader.
 */
function canonicalResource(env: Env, value: string) {
  const base = env.APP_URL.replace(/\/$/, "");
  return value.startsWith(`${base}/mcp/spaces/`) && SPACE_PATH.test(value.slice(base.length).replace(/\/+$/, "")) ? `${base}/mcp` : value;
}

function canonicalParams(env: Env, params: URLSearchParams) {
  const values = params.getAll("resource");
  if (!values.some((v) => canonicalResource(env, v) !== v)) return false;
  params.delete("resource");
  for (const v of values) params.append("resource", canonicalResource(env, v));
  return true;
}

/** The authorization request with any space-URL `resource` replaced by the canonical one. */
export function withCanonicalResource(env: Env, request: Request) {
  const url = new URL(request.url);
  return canonicalParams(env, url.searchParams) ? new Request(url, request) : request;
}

/** Same for a form-encoded token request (code exchange and refresh). */
async function canonicalTokenRequest(env: Env, request: Request) {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/oauth/token") return request;
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")) return request;
  const params = new URLSearchParams(await request.clone().text());
  if (!canonicalParams(env, params)) return request;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, { method: "POST", headers, body: params.toString() });
}

const resourceMetadata = (env: Env, issuer: string, resource = `${env.APP_URL.replace(/\/$/, "")}/mcp`) => ({
  resource,
  authorization_servers: [issuer],
  resource_name: brandOf("en"),
});

function oauthOptions(env: Env, defaultHandler: ExportedHandler<Env>): OAuthProviderOptions<Env> {
  const base = env.APP_URL.replace(/\/$/, "");
  return {
    apiRoute: "/mcp",
    apiHandler,
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [MCP_SCOPE, "offline_access"],
    requiredScopes: [MCP_SCOPE],
    resourceMetadata: resourceMetadata(env, base),
    clientIdMetadataDocumentEnabled: true,
    // A connection counts from the code exchange: consents the client never redeemed stay hidden.
    tokenExchangeCallback: async ({ grantType, props }) => {
      if (grantType === "authorization_code") await activateConnection(env, props as McpAuthProps);
    },
  };
}

const METADATA_PATH = "/.well-known/oauth-protected-resource";

/**
 * With AUTH bound: /mcp accepts only tokens auth issued, and points clients there to get one.
 * A space's own address names itself as the resource, so that auth can preselect that space on the
 * consent page. Its tokens are still issued for, and checked against, /mcp.
 */
function sharedSignIn(env: Env, auth: AuthService, defaultHandler: ExportedHandler<Env>) {
  if (!env.AUTH_ISSUER) throw new Error("AUTH is bound but AUTH_ISSUER is not set");
  const issuer = env.AUTH_ISSUER;
  const root = resourceMetadata(env, issuer).resource;
  const serverFor = (path: string) => {
    const space = /^\/mcp(\/spaces\/[A-Za-z0-9_-]+)\/?$/.exec(path)?.[1] ?? "";
    return new OAuthResourceServer<Env, McpAuthProps>({
      resourceMetadata: resourceMetadata(env, issuer, root + space),
      requiredScopes: [MCP_SCOPE],
      validateToken: () => async (resource, token) => {
        const valid = await auth.validateToken<McpAuthProps>(root, token);
        return valid && { ...valid, audience: resource };
      },
      handler: apiHandler,
    });
  };
  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const { pathname } = new URL(request.url);
      const path = pathname.startsWith(`${METADATA_PATH}/`) ? pathname.slice(METADATA_PATH.length) : pathname;
      if (/^\/(mcp|\.well-known\/oauth-protected-resource)(\/|$)/.test(path)) return serverFor(path).fetch(request, env, ctx);
      return defaultHandler.fetch!(request as Parameters<NonNullable<typeof defaultHandler.fetch>>[0], env, ctx);
    },
  };
}

export function createOAuthProvider(env: Env, defaultHandler: ExportedHandler<Env>) {
  if (env.AUTH) return sharedSignIn(env, env.AUTH, defaultHandler);
  const provider = new OAuthProvider<Env>(oauthOptions(env, defaultHandler));
  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      return provider.fetch(await canonicalTokenRequest(env, request), env, ctx);
    },
  };
}
