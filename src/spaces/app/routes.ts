import { Hono } from "hono";

import type { SessionUser } from "../../auth";
import type { Env } from "../../env";
import { localeFromHeaders } from "../../i18n";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { loadMemberSpace } from "../../platform/spaces";
import { platformStyle } from "./page-style";
import { appStub } from "./stub";

/**
 * What the owner's page may do, as its first element. The page is shown only
 * through srcdoc in an iframe with sandbox="allow-scripts allow-forms"
 * (public/types/app.js): an opaque origin with no cookies, no storage and no
 * access to this site. This policy adds that nothing loads from or goes to the
 * network. Leaving by navigation is stopped by the surrounding page's frame-src
 * (SPACE_PAGE_CSP). Known gap: browsers have no working switch for WebRTC, so a
 * page written to leak could still send out what its viewer can read in the app.
 */
const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** For the space pages: the app page (srcdoc, so not matched) cannot navigate its frame anywhere, this site's sign-in page included. */
export const SPACE_PAGE_CSP = "frame-src 'none'";

/** Defines window.app in the page; the other end is public/types/app.js. */
const bridge = (about: { viewer: unknown; locale: string }) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>
(() => {
  const host = window.parent;
  const waiting = new Map();
  const listeners = new Set();
  let next = 1;
  const ask = (op, data) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    host.postMessage({ app: op, id, ...data }, "*");
  });
  // Files arrive as Blobs and get a URL of this page's own origin, kept so that drawing a list again loads nothing.
  // A few at a time: a page may ask for a whole gallery at once.
  const urls = new Map();
  const queue = [];
  let loading = 0;
  const pump = () => {
    while (queue.length && loading < 6) {
      const { fileId, size, resolve, reject } = queue.shift();
      loading++;
      ask("file", { fileId, size }).then((blob) => resolve(URL.createObjectURL(blob)), reject).finally(() => { loading--; pump(); });
    }
  };
  const fileUrl = (fileId, { size = "full" } = {}) => {
    const key = size + ":" + fileId;
    if (!urls.has(key)) {
      const url = new Promise((resolve, reject) => { queue.push({ fileId, size, resolve, reject }); pump(); });
      urls.set(key, url);
      url.catch(() => urls.delete(key));
    }
    return urls.get(key);
  };
  addEventListener("message", (event) => {
    if (event.source !== host || !event.data) return;
    const { app: kind, id, ok, value, error } = event.data;
    if (kind === "change") for (const listener of listeners) listener();
    const call = kind === "reply" && waiting.get(id);
    if (!call) return;
    waiting.delete(id);
    if (ok) call.resolve(value);
    else call.reject(new Error(error));
  });
  const about = ${JSON.stringify(about).replaceAll("<", "\\u003c")};
  window.app = Object.freeze({
    viewer: Object.freeze(about.viewer),
    locale: about.locale,
    call: (action, args = {}) => ask("call", { action, args }),
    state: (query = {}) => ask("state", { query }),
    upload: (file) => ask("upload", { file }),
    file: fileUrl,
    open: (fileId) => ask("open", { fileId }),
    onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  });
})();
</script>
`;

/** Mounted under /api by routes/api.ts (session required). */
export const appApi = new Hono<{ Bindings: Env; Variables: { user: SessionUser } }>();

appApi.get("/spaces/:spaceId/app/page", async (c) => {
  const { space, actor } = await loadMemberSpace(c.env, c.req.param("spaceId"), c.get("user").id, "Web");
  if (space.type !== "app") throw new SpaceError("not_found", "Not an app space.");
  const wantsDraft = c.req.query("draft") !== undefined;
  if (wantsDraft && !hasRole(actor.role, "owner")) throw new SpaceError("forbidden", "Only the owner can see the draft.");
  const stub = appStub(c.env, space.id);
  const { content, draft } = wantsDraft ? await stub.readDraft() : { ...(await stub.readFile("index.html")), draft: 0 };
  if (content === null) throw new SpaceError("not_found", wantsDraft ? "There is no draft: it was published, or another page was." : "This app has no page yet.");
  const about = { viewer: { userId: actor.userId, name: actor.displayName, role: actor.role }, locale: localeFromHeaders(c.req.raw.headers) };
  // Ahead of the author's own doctype: a second doctype is ignored and <html>/<head> attributes still apply.
  // JSON, never HTML: the page must not be reachable as a document of this site.
  const style = await platformStyle(c.env, content);
  return c.json({ html: bridge(about) + style + content, styled: style !== "", draft });
});

/** Tells an open page when the state changes (AppSpaceDO.fetch). For the surrounding page: the app's own page has no network. */
appApi.get("/spaces/:spaceId/app/live", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error: { code: "invalid_input", message: "Expected a WebSocket upgrade" } }, 426);
  // Browsers let any site open a WebSocket to this one, with the member's cookies.
  if (c.req.header("origin") !== new URL(c.env.APP_URL).origin) throw new SpaceError("forbidden", "Same-origin connections only");
  const { space, actor } = await loadMemberSpace(c.env, c.req.param("spaceId"), c.get("user").id, "Web");
  if (space.type !== "app") throw new SpaceError("not_found", "Not an app space.");
  const upgraded = await appStub(c.env, space.id).fetch(new Request(c.req.url, { headers: { upgrade: "websocket", "x-user-id": actor.userId } }));
  // A fresh response: the DO's has immutable headers, and middleware adds security headers.
  return new Response(upgraded.body, { status: upgraded.status, headers: new Headers(upgraded.headers), webSocket: upgraded.webSocket });
});
