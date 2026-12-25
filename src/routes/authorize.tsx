import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";

import { getSessionUser } from "../auth";
import type { Env } from "../env";
import { localeFromHeaders } from "../i18n";
import { messagesFor } from "../i18n/messages";
import { MCP_SCOPE, withCanonicalResource } from "../oauth";
import { createConnection, type McpAuthProps } from "../platform/connections";
import { listSpacesForUser } from "../platform/spaces";
import { ConsentPage, ErrorPage } from "../ui";

export const authorize = new Hono<{ Bindings: Env }>();

/** With AUTH bound, consent happens there: this address does not exist. */
authorize.use("/authorize", async (c, next) => (c.env.AUTH ? c.notFound() : next()));

function failure(error: unknown) {
  // A fresh Response: Response.redirect() has immutable headers, which secureHeaders() then fails to set.
  if (error instanceof AuthorizationError && error.redirectTo) return new Response(null, { status: 302, headers: { location: error.redirectTo } });
  if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
    const message = error instanceof AuthorizationError ? error.description : "This application could not be verified.";
    return { message };
  }
  throw error;
}

authorize.get("/authorize", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) {
    const url = new URL(c.req.url);
    return c.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  try {
    const oauthRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(withCanonicalResource(c.env, c.req.raw));
    const details = await c.env.OAUTH_PROVIDER.describeConsent(oauthRequest);
    const spaces = await listSpacesForUser(c.env, user.id);
    // Clients that send the space URL as their resource get that space preselected.
    const hinted = new URL(c.req.url).searchParams.get("resource")?.match(/\/mcp\/spaces\/([^/?#]+)/)?.[1];
    const preselect = hinted && spaces.some((s) => s.id === hinted) ? hinted : null;
    const consent = await c.env.OAUTH_PROVIDER.beginConsent(oauthRequest);
    const page = await c.html(
      <ConsentPage
        locale={localeFromHeaders(c.req.raw.headers)}
        user={user}
        clientName={details.clientName}
        clientDomain={details.clientDomain}
        redirectHost={details.redirectHost}
        redirectIsLoopback={details.redirectIsLoopback}
        handle={consent.handle}
        spaces={spaces}
        preselect={preselect}
      />,
    );
    consent.headers.forEach((value, key) => page.headers.append(key, value));
    return page;
  } catch (error) {
    const result = failure(error);
    return result instanceof Response ? result : c.html(<ErrorPage locale={localeFromHeaders(c.req.raw.headers)} user={user} title={messagesFor(localeFromHeaders(c.req.raw.headers)).consent.failed} message={result.message} />, 400);
  }
});

authorize.post("/authorize", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.text("Sign in required", 401);
  try {
    const form = await c.req.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await c.env.OAUTH_PROVIDER.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const access = String(form.get("access") ?? "root");
    let spaceId: string | null = null;
    if (access !== "root") {
      const spaces = await listSpacesForUser(c.env, user.id);
      if (!spaces.some((s) => s.id === access)) return c.text("Space not found", 403);
      spaceId = access;
    }

    // Space access is governed by roles, not scopes: approve the platform scope plus refresh.
    const approved = await c.env.OAUTH_PROVIDER.approveConsent(c.req.raw, handle, {
      scope: [MCP_SCOPE, "offline_access"],
    });
    const details = await c.env.OAUTH_PROVIDER.describeConsent(approved.request);
    const connectionId = await createConnection(c.env, {
      userId: user.id,
      clientId: approved.request.clientId,
      clientName: details.clientName.slice(0, 80),
      spaceId,
    });
    const props: McpAuthProps = { userId: user.id, connectionId, clientName: details.clientName.slice(0, 80), spaceId };
    const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
      request: approved.request,
      userId: user.id,
      metadata: { connectionId, spaceId },
      scope: approved.request.scope,
      props,
    });
    approved.headers.set("location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    const result = failure(error);
    return result instanceof Response ? result : c.html(<ErrorPage locale={localeFromHeaders(c.req.raw.headers)} user={user} title={messagesFor(localeFromHeaders(c.req.raw.headers)).consent.failed} message={result.message} />, 400);
  }
});
