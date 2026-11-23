import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";

import { createAuth, getSessionUser } from "./auth";
import type { Env, NotifyMessage } from "./env";
import { createOAuthProvider } from "./oauth";
import { SpaceError } from "./platform/errors";
import { listSpacesForUser, previewInvitation } from "./platform/spaces";
import { dispatchNotification, sweepOutbox } from "./push/notify";
import { api } from "./routes/api";
import { authorize } from "./routes/authorize";
import { spaceTypes } from "./spaces/registry";
import { ErrorPage, HomePage, InvitePage, LoginPage, SettingsPage, SpacePage, SpacesPage } from "./ui";

const app = new Hono<{ Bindings: Env }>();

app.use("*", secureHeaders());

function safeNext(value: string | undefined) {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/spaces";
  return value;
}

app.get("/health", (c) => c.json({ status: "ok", service: "agent-space" }));
app.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));
app.route("/api", api);
app.route("/", authorize);

app.get("/", async (c) => ((await getSessionUser(c.env, c.req.raw.headers)) ? c.redirect("/spaces") : c.html(<HomePage />)));

app.get("/login", (c) => c.html(<LoginPage next={safeNext(c.req.query("next"))} showPassword={c.env.APP_ENVIRONMENT !== "production"} />));

app.get("/spaces", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/spaces");
  const types = [...spaceTypes.values()].map((t) => ({ id: t.id, displayName: t.displayName }));
  return c.html(<SpacesPage user={user} spaces={await listSpacesForUser(c.env, user.id)} types={types} />);
});

app.get("/spaces/:spaceId", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect(`/login?next=${encodeURIComponent(c.req.path)}`);
  return c.html(<SpacePage user={user} spaceId={c.req.param("spaceId")} />);
});

app.get("/invite/:token", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  const token = c.req.param("token");
  try {
    const preview = await previewInvitation(c.env, token);
    return c.html(<InvitePage user={user} token={token} spaceName={preview.spaceName} role={preview.invitation.role} error={null} />);
  } catch (error) {
    if (!(error instanceof SpaceError)) throw error;
    return c.html(<InvitePage user={user} token={token} spaceName={null} role={null} error={error.message} />, 404);
  }
});

app.get("/settings", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/settings");
  return c.html(<SettingsPage user={user} mcpUrl={`${c.env.APP_URL.replace(/\/$/, "")}/mcp`} />);
});

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/mcp")) {
    return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  if (asset.status !== 404) return asset;
  return c.html(<ErrorPage title="Not found" message="This page does not exist." />, 404);
});

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
});

const defaultHandler: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
};

export { app };

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return createOAuthProvider(env, defaultHandler).fetch(request, env, ctx);
  },
  async queue(batch: MessageBatch<NotifyMessage>, env: Env) {
    for (const message of batch.messages) {
      try {
        await dispatchNotification(env, message.body);
        message.ack();
      } catch (error) {
        console.error("notification dispatch failed", error);
        message.retry();
      }
    }
  },
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sweepOutbox(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env, NotifyMessage>;
