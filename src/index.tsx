import { type Context, Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";

import { createAuth, getSessionUser, passwordSignIn } from "./auth";
import type { Env, NotifyMessage } from "./env";
import { DEFAULT_LOCALE, isLocale, type Locale, LOCALE_COOKIE, LOCALES, localeFromHeaders } from "./i18n";
import { messagesFor } from "./i18n/messages";
import { safeNext } from "./lib/next";
import { createOAuthProvider } from "./oauth";
import { sweepBlobs } from "./platform/blobs";
import { SpaceError } from "./platform/errors";
import { purgeSpace, sweepPurges } from "./platform/purge";
import { listSpacesForUser, previewInvitation } from "./platform/spaces";
import { monthBill, rollupUsage, spaceBills } from "./platform/billing";
import { reportUsage, sharedBills } from "./platform/shared-billing";
import { sweepUsageEmails } from "./platform/usage-emails";
import { usageForUser } from "./platform/usage";
import { dispatchNotification, sweepOutbox } from "./push/notify";
import { dispatchReminder, sweepReminders } from "./push/reminders";
import { runSchedule, sweepSchedules } from "./spaces/app/schedules";
import { api } from "./routes/api";
import { SPACE_PAGE_CSP } from "./spaces/app/routes";
import { connectorRoutes } from "./spaces/machine/routes";
import { authorize } from "./routes/authorize";
import { AgentsPage, ErrorPage, HomePage, InvitePage, LoginCodePage, LoginPage, NewSpacePage, ReleasesPage, PrivacyPage, TermsPage, SettingsPage, UsagePage, SpacePage, SpacesPage } from "./ui";
import { localizedPath, robotsTxt, sitemapXml, switchLocale } from "./seo";
import { projectSite, site, SITE } from "./sites";
import { ProjectHome } from "./sites/project";
import { AnyAgentPage } from "./sites/machine/any-agent";
import { ClientPage } from "./sites/machine/client";
import { CLIENTS } from "./sites/machine/client-messages";
import { ComparePage } from "./sites/machine/compare";
import { COMPARISONS } from "./sites/machine/compare-messages";
import { KelivoUseCase } from "./sites/machine/kelivo";
import { llmsTxt } from "./sites/machine/llms";
import { PricingPage } from "./sites/machine/pricing";
import { spaceTypes } from "./spaces/registry";
import { setAppVersion } from "./version";

const app = new Hono<{ Bindings: Env }>();

app.use("*", secureHeaders());
app.use("*", async (c, next) => {
  setAppVersion(c.env.APP_VERSION);
  await next();
});

app.get("/health", (c) => c.json({ status: "ok", service: "agent-space" }));
app.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));
app.route("/api", api);
// The connector on a shared computer: pairing and its WebSocket (machine secret, no session).
if (spaceTypes.has("machine")) app.route("/", connectorRoutes);
app.route("/", authorize);

const localeOf = (c: { req: { raw: Request } }) => localeFromHeaders(c.req.raw.headers);

type App = typeof app;

/** Language switch: remember the choice for a year and go back to the page it was made on. */
const switchLanguage = (c: Context<{ Bindings: Env }>) => {
  const locale = c.req.param("locale");
  if (!isLocale(locale)) return c.redirect("/");
  // app.js adds ?next=<current page> (the site sends no Referer); the referer is a fallback.
  let back = c.req.query("next") ? safeNext(c.req.query("next")) : "/";
  if (!c.req.query("next")) {
    try {
      const referer = new URL(c.req.header("referer") ?? "");
      if (referer.origin === new URL(c.req.url).origin) back = safeNext(referer.pathname + referer.search);
    } catch {
      // No or foreign referer: go home.
    }
  }
  c.header("set-cookie", `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${c.req.url.startsWith("https:") ? "; Secure" : ""}`);
  return c.redirect(switchLocale(back, locale));
};
app.get("/locale/:locale", switchLanguage);

/** A public page: one address per language, and the plain one sends Chinese readers to theirs (src/seo.tsx). */
function publicPage(app: App, path: string, render: (c: Context<{ Bindings: Env }>, locale: Locale) => Promise<Response>) {
  for (const locale of LOCALES) {
    app.get(localizedPath(path, locale), async (c) => {
      if (locale !== DEFAULT_LOCALE) return render(c, locale);
      c.header("vary", "Accept-Language, Cookie");
      const viewer = localeOf(c);
      return viewer === locale ? render(c, locale) : c.redirect(localizedPath(path, viewer) + new URL(c.req.url).search);
    });
  }
}

publicPage(app, "/", async (c, locale) => ((await getSessionUser(c.env, c.req.raw.headers)) ? c.redirect("/spaces") : c.html(<HomePage locale={locale} />)));
app.get("/zh/", (c) => c.redirect(localizedPath("/", "zh-CN"), 301));
// Chinese pages live under /zh; people and crawlers also guess the full locale name.
app.get("/zh-CN/*", (c) => {
  const url = new URL(c.req.url);
  return c.redirect(`/zh${url.pathname.slice("/zh-CN".length).replace(/\/$/, "")}${url.search}`, 301);
});

// Claude and search engines look for a site's icon here. The three sites share public/, so each picks its own.
app.get("/favicon.ico", async (c) => {
  const icon = await c.env.ASSETS.fetch(new URL(site.icon.replace(/svg$/, "ico"), c.req.url));
  // A copy, because the asset's own headers cannot be added to.
  return new Response(icon.body, icon);
});
app.get("/robots.txt", (c) => c.text(robotsTxt()));
app.get("/sitemap.xml", (c) => c.body(sitemapXml(), 200, { "content-type": "application/xml; charset=utf-8" }));

publicPage(app, "/releases", async (c, locale) => c.html(<ReleasesPage locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));

if (SITE === "machine") {
  app.get("/llms.txt", (c) => c.text(llmsTxt()));
  publicPage(app, "/pricing", async (c, locale) => c.html(<PricingPage locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
  publicPage(app, "/add-computer-use-to-any-agent", async (c, locale) => c.html(<AnyAgentPage locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
  for (const client of CLIENTS) {
    publicPage(app, `/use-cases/${client}`, async (c, locale) => c.html(<ClientPage client={client} locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
  }
  for (const id of COMPARISONS) {
    publicPage(app, `/compare/${id}`, async (c, locale) => c.html(<ComparePage id={id} locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
  }
  publicPage(app, "/use-cases/kelivo", async (c, locale) => c.html(<KelivoUseCase locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
}

publicPage(app, "/privacy", async (c, locale) => c.html(<PrivacyPage locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));
publicPage(app, "/terms", async (c, locale) => c.html(<TermsPage locale={locale} user={await getSessionUser(c.env, c.req.raw.headers)} />));

app.get("/login", (c) =>
  c.html(<LoginPage locale={localeOf(c)} next={safeNext(c.req.query("next"))} showPassword={passwordSignIn(c.env)} />),
);

// The link in the sign-in email. Opening it signs nothing in by itself: link
// scanners and Safari's address-bar preload fetch pages too, and a one-time
// code they used up would leave the person with a dead link. The button does it.
app.get("/login/code", (c) =>
  c.html(<LoginCodePage locale={localeOf(c)} email={c.req.query("email") ?? ""} code={c.req.query("code") ?? ""} next={safeNext(c.req.query("next"))} />),
);

const mcpUrlOf = (c: { env: Env }) => `${c.env.APP_URL.replace(/\/$/, "")}/mcp`;

app.get("/spaces", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/spaces");
  return c.html(<SpacesPage locale={localeOf(c)} user={user} spaces={await listSpacesForUser(c.env, user.id)} />);
});

app.get("/spaces/new", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/spaces/new");
  return c.html(<NewSpacePage locale={localeOf(c)} user={user} spaces={await listSpacesForUser(c.env, user.id)} />);
});

/** Platform views every space has; a type adds its own through `webViews`. */
const PLATFORM_VIEWS = ["activity", "settings"];

async function spacePage(c: Context<{ Bindings: Env }>, view: string) {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  // With the query: a draft's link is /spaces/:id?draft.
  if (!user) return c.redirect(`/login?next=${encodeURIComponent(c.req.path + new URL(c.req.url).search)}`);
  const spaceId = c.req.param("spaceId")!;
  const spaces = await listSpacesForUser(c.env, user.id);
  if (view !== "home") {
    const type = spaceTypes.get(spaces.find((s) => s.id === spaceId)?.type ?? "");
    if (!PLATFORM_VIEWS.includes(view) && !type?.webViews?.includes(view) && !type?.hiddenWebViews?.includes(view)) {
      const m = messagesFor(localeOf(c)).errors;
      return c.html(<ErrorPage locale={localeOf(c)} user={user} title={m.notFoundTitle} message={m.notFound} />, 404);
    }
  }
  c.header("content-security-policy", SPACE_PAGE_CSP);
  return c.html(<SpacePage locale={localeOf(c)} user={user} spaceId={spaceId} view={view} spaces={spaces} />);
}

app.get("/spaces/:spaceId", (c) => spacePage(c, "home"));
app.get("/spaces/:spaceId/:view", (c) => spacePage(c, c.req.param("view")));

app.get("/invite/:token", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  const token = c.req.param("token");
  try {
    const preview = await previewInvitation(c.env, token);
    const spaces = user ? await listSpacesForUser(c.env, user.id) : [];
    return c.html(<InvitePage locale={localeOf(c)} user={user} token={token} spaceName={preview.spaceName} role={preview.invitation.role} error={null} spaces={spaces} />);
  } catch (error) {
    if (!(error instanceof SpaceError)) throw error;
    return c.html(<InvitePage locale={localeOf(c)} user={user} token={token} spaceName={null} role={null} error={error.message} />, 404);
  }
});

app.get("/usage", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/usage");
  const spaces = await listSpacesForUser(c.env, user.id);
  // ?space=<id>: one of the user's spaces; any other value shows them all.
  const selected = spaces.find((s) => s.id === c.req.query("space")) ?? null;
  const owned = spaces.filter((s) => s.role === "owner").map((s) => s.id);
  const [usage, bills] = await Promise.all([
    usageForUser(c.env, user.id, Date.now(), selected?.id),
    c.env.BILLING ? sharedBills(c.env, user.id, owned) : Promise.all([monthBill(c.env, user.id), spaceBills(c.env, user.id)]).then(([bill, spaceBills]) => ({ bill, spaceBills, payments: null })),
  ]);
  return c.html(<UsagePage locale={localeOf(c)} user={user} spaces={spaces} usage={usage} bills={bills} selected={selected} paid={c.req.query("paid")} />);
});

app.get("/settings", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/settings");
  return c.html(<SettingsPage locale={localeOf(c)} user={user} spaces={await listSpacesForUser(c.env, user.id)} />);
});

app.get("/agents", async (c) => {
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.redirect("/login?next=/agents");
  return c.html(<AgentsPage locale={localeOf(c)} user={user} mcpUrl={mcpUrlOf(c)} spaces={await listSpacesForUser(c.env, user.id)} />);
});

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/mcp")) {
    return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
  }
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  if (asset.status !== 404) return asset;
  const m = messagesFor(localeOf(c)).errors;
  return c.html(<ErrorPage locale={localeOf(c)} title={m.notFoundTitle} message={m.notFound} />, 404);
});

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
});

const defaultHandler: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
};

export { app };
export { ProductRpc } from "./product-rpc";
export { AppSpaceDO } from "./spaces/app/do";
export { MachineDO } from "./spaces/machine/do";

/**
 * agentspace.* (PROJECT_URL), where App Space used to be: the project's introduction page, the release
 * notes, the privacy policy and the terms. Every other address belongs to App Space and goes to the same path on
 * APP_URL. 308 keeps the method and body, so MCP and OAuth POSTs from agents still arrive there.
 * Browsers may keep the redirect for an hour only, so that a release can be rolled back.
 */
const project: App = new Hono<{ Bindings: Env }>();
project.use("*", secureHeaders());
project.use("*", async (c, next) => {
  setAppVersion(c.env.APP_VERSION);
  await next();
});
project.get("/health", (c) => c.json({ status: "ok", service: "agent-space" }));
project.get("/locale/:locale", switchLanguage);
publicPage(project, "/", async (c, locale) => c.html(<ProjectHome locale={locale} />));
publicPage(project, "/releases", async (c, locale) => c.html(<ReleasesPage locale={locale} user={null} of={projectSite} />));
publicPage(project, "/privacy", async (c, locale) => c.html(<PrivacyPage locale={locale} user={null} of={projectSite} />));
publicPage(project, "/terms", async (c, locale) => c.html(<TermsPage locale={locale} user={null} of={projectSite} />));
project.get("/robots.txt", (c) => c.text(robotsTxt(projectSite)));
project.get("/sitemap.xml", (c) => c.body(sitemapXml(projectSite), 200, { "content-type": "application/xml; charset=utf-8" }));
project.notFound((c) => {
  const { pathname, search } = new URL(c.req.url);
  c.header("cache-control", "public, max-age=3600");
  // Assigned, not resolved: a path like //host must not become another host.
  const target = new URL(c.env.APP_URL);
  target.pathname = pathname;
  target.search = search;
  return c.redirect(target.toString(), 308);
});

const onProjectHost = (request: Request, env: Env) => {
  if (!env.PROJECT_URL) return false;
  const host = new URL(env.PROJECT_URL).host;
  return host !== new URL(env.APP_URL).host && new URL(request.url).host === host;
};

const MOVED_PATH = /^\/(?:mcp\/|api\/)?spaces\/([A-Za-z0-9_-]+)(?:\/|$)/;

/**
 * A space that moved to another deployment (`space_moved`): its pages, API and MCP address here
 * redirect to the same path there. 308 keeps the method, so agents follow it too.
 */
export async function movedSpaceRedirect(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const spaceId = MOVED_PATH.exec(url.pathname)?.[1];
  if (!spaceId) return null;
  const moved = await env.DB.prepare("SELECT host FROM space_moved WHERE space_id = ?").bind(spaceId).first<{ host: string }>();
  if (!moved || moved.host.toLowerCase() === url.hostname.toLowerCase()) return null;
  const target = new URL(url.pathname + url.search, `https://${moved.host}`);
  return new Response(null, { status: 308, headers: { location: target.toString() } });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const moved = await movedSpaceRedirect(request, env);
    if (moved) return moved;
    return onProjectHost(request, env) ? project.fetch(request, env, ctx) : createOAuthProvider(env, defaultHandler).fetch(request, env, ctx);
  },
  async queue(batch: MessageBatch<NotifyMessage>, env: Env) {
    const handle = async (message: Message<NotifyMessage>) => {
      try {
        const body = message.body;
        if (body.kind === "reminder") await dispatchReminder(env, body);
        else if (body.kind === "app_run") await runSchedule(env, body);
        else if (body.kind === "purge_space") await purgeSpace(env, body.spaceId);
        else await dispatchNotification(env, body);
        message.ack();
      } catch (error) {
        console.error("notification dispatch failed", error);
        message.retry();
      }
    };
    // An app's action can take 20 s: run them last and side by side, so they hold up neither the pushes nor each other.
    const isRun = (message: Message<NotifyMessage>) => message.body.kind === "app_run";
    for (const message of batch.messages.filter((m) => !isRun(m))) await handle(message);
    await Promise.all(batch.messages.filter(isRun).map(handle));
  },
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([sweepOutbox(env), sweepReminders(env), sweepSchedules(env), sweepBlobs(env), sweepPurges(env), rollupUsage(env), reportUsage(env), sweepUsageEmails(env)]).then(() => undefined));
  },
} satisfies ExportedHandler<Env, NotifyMessage>;
