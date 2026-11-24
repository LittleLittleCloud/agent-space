import { OAuthProvider, type OAuthProviderOptions, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";

import type { Env } from "./env";
import { handleMcpRequest } from "./mcp/server";
import type { McpAuthProps } from "./platform/connections";

export const MCP_SCOPE = "spaces";

/** A connection stays signed in while its agent keeps refreshing; 30 days unused and it must sign in again. */
const REFRESH_TOKEN_IDLE_TTL = 30 * 24 * 60 * 60;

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
    refreshTokenTTL: REFRESH_TOKEN_IDLE_TTL,
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL,
    requiredScopes: [MCP_SCOPE],
    resourceMetadata: {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      resource_name: "Agent Space",
    },
    clientIdMetadataDocumentEnabled: true,
  };
}

export function createOAuthProvider(env: Env, defaultHandler: ExportedHandler<Env>) {
  return new OAuthProvider<Env>(oauthOptions(env, defaultHandler));
}
