// App space type: home is the owner's page in a sandboxed frame; the Actions tab lists what the app can do.
// The frame's other end is the bridge in src/spaces/app/routes.ts; strings come from src/spaces/app/text.ts.
import { $, api, esc, t, th, toast, tool } from "../lib.js";

const m = (key, vars) => t(`types.app.${key}`, vars);
const mh = (key, vars) => th(`types.app.${key}`, vars);

/** Requests one page may have open at once; a runaway loop fails instead of flooding the API. */
const MAX_OPEN = 20;
/** A change is announced once the page has had no request open for this long, or after MAX_WAIT at the latest. */
const SETTLE = 150;
const MAX_WAIT = 10_000;

export function setup(ctx) {
  ctx.setSubtitle(m("title"));
}

/** The page names files by id; anything else could point the request at another address of this site. */
const FILE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function fileUrl(spaceId, fileId, size = "full") {
  if (typeof fileId !== "string" || !FILE_ID.test(fileId) || !["full", "thumb"].includes(size)) throw new Error(m("badFile"));
  return `/api/spaces/${spaceId}/blobs/${fileId}/${size}`;
}

/** A request whose body or answer is a file; throws the server's message. */
async function fetchFile(url, init) {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  if (res.ok) return res;
  const data = await res.json().catch(() => ({}));
  throw new Error(data?.error?.message ?? t("common.requestFailed", { status: res.status }));
}

const load = (spaceId) => tool(spaceId, "list_actions");

const emptyHtml = (ctx) =>
  `<section class="card stack-sm"><h2 style="margin:0">${mh("emptyTitle")}</h2><p class="muted" style="margin:0">${mh(ctx.you.role === "owner" ? "emptyOwner" : "emptyMember")}</p></section>`;

/** Answers the page's requests with this space's tools, as the signed-in member. Nothing else is reachable from it. */
function connect(frame, spaceId) {
  let open = 0;
  let seq = null;
  let changedAt = null;
  let timer;
  const send = (message) => frame.contentWindow?.postMessage(message, "*");
  const seen = (stateSeq) => {
    const changed = seq !== null && stateSeq > seq;
    seq = Math.max(seq ?? 0, stateSeq);
    if (changed) changedAt ??= Date.now();
    settle();
  };
  // Pages re-read their state on every change, so a page that makes several calls in a row hears about them once.
  const settle = () => {
    clearTimeout(timer);
    if (changedAt !== null) timer = setTimeout(announce, SETTLE);
  };
  const announce = () => {
    // Busy again: the request that is open settles it when it ends.
    if (open && Date.now() - changedAt < MAX_WAIT) return;
    changedAt = null;
    send({ app: "change" });
  };
  const handlers = {
    async call({ action, args }) {
      const { result, stateSeq } = await tool(spaceId, "call_action", { action, args });
      return { value: result, stateSeq };
    },
    async state({ query }) {
      const { values, stateSeq } = await tool(spaceId, "get_state", query);
      return { value: values, stateSeq };
    },
    async upload({ file }) {
      if (!(file instanceof Blob)) throw new Error(m("badFile"));
      const res = await fetchFile(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
      const { blobId, kind, mime, bytes, width, height } = await res.json();
      return { value: { id: blobId, kind, mime, bytes, width, height } };
    },
    async file({ fileId, size }) {
      return { value: await (await fetchFile(fileUrl(spaceId, fileId, size))).blob() };
    },
    // Only in answer to a click: the browser blocks a new tab otherwise.
    open({ fileId }) {
      window.open(fileUrl(spaceId, fileId), "_blank", "noopener");
      return {};
    },
  };
  window.addEventListener("message", async (event) => {
    // The frame's origin is opaque ("null"), so the sender is recognised by its window.
    if (event.source !== frame.contentWindow || !event.data) return;
    const { app: op, id } = event.data;
    if (!Object.hasOwn(handlers, op)) return;
    if (open >= MAX_OPEN) return send({ app: "reply", id, ok: false, error: m("busy") });
    open++;
    try {
      const { value, stateSeq } = await handlers[op](event.data);
      send({ app: "reply", id, ok: true, value });
      if (stateSeq !== undefined) seen(stateSeq);
    } catch (error) {
      send({ app: "reply", id, ok: false, error: error?.message ?? String(error) });
    } finally {
      open--;
      settle();
    }
  });
  return { seen };
}

/** The app fills the page (see "App spaces" in styles.css), so there is no heading of ours above it. */
function renderHome(ctx) {
  let shown = 0;
  let page = null;
  return {
    async refresh() {
      const app = await load(ctx.spaceId);
      if (!app.pageVersion) {
        ctx.root.innerHTML = `<div class="stack">${emptyHtml(ctx)}</div>`;
      } else if (!shown) {
        shown = app.pageVersion;
        const frame = document.createElement("iframe");
        // Never allow-same-origin: with it the owner's code would act as the member, in all their spaces.
        frame.setAttribute("sandbox", "allow-scripts allow-forms");
        frame.title = ctx.space.name;
        frame.className = "app-frame";
        const { html, styled } = await api(`/api/spaces/${ctx.spaceId}/app/page`);
        // Same background as the page will have, so nothing flashes before it is drawn.
        if (styled) frame.style.background = "var(--bg)";
        frame.srcdoc = html;
        page = connect(frame, ctx.spaceId);
        ctx.root.replaceChildren(frame);
      } else if (app.pageVersion > shown) {
        // Not reloaded by itself: the member may be typing.
        shown = app.pageVersion;
        toast(m("newVersion"), { action: m("reload"), onAction: ctx.reload, timeout: 25_000 });
      }
      page?.seen(app.stateSeq);
    },
  };
}

function renderActions(ctx) {
  ctx.root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><div><h1>${mh("view.actions")}</h1><p class="sub">${mh("actionsHint")}</p></div></div>
    <section class="card flush"><div class="list" id="actions"><div class="list-empty">${th("common.loading")}</div></div></section>
    <p class="small muted" id="app-usage" style="margin:0"></p>
  </div>`;
  return {
    async refresh() {
      const app = await load(ctx.spaceId);
      const line = (text) => `<span class="meta" style="white-space:normal">${text}</span>`;
      const plan = ({ daily, everyMinutes, nextRunAt, lastRunAt, lastError }) =>
        [
          daily ? mh("daily", { time: daily }) : mh("every", { minutes: everyMinutes }),
          nextRunAt ? mh("nextRun", { at: nextRunAt }) : `<strong>${mh("paused")}</strong>`,
          lastRunAt && (lastError ? mh("lastFailed", { at: lastRunAt, error: lastError }) : mh("lastRun", { at: lastRunAt })),
        ]
          .filter(Boolean)
          .join(" · ");
      const rows = app.actions.map(
        (a) => `<div class="list-row divided"><span class="text"><span class="title">${esc(a.name)}</span>${line(esc(a.description))}${a.schedule ? line(plan(a.schedule)) : ""}${a.hosts.length ? line(mh("contacts", { hosts: a.hosts.join(", ") })) : ""}</span></div>`,
      );
      $("#actions").innerHTML = rows.join("") || `<div class="list-empty">${mh("noActions")}</div>`;
      $("#app-usage").textContent = `${m("version", { version: app.version })} · ${m("runs", { runs: app.runsToday, limit: app.runsPerDay })}`;
    },
  };
}

export const views = { home: renderHome, actions: renderActions };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId) {
  const app = await load(spaceId);
  return [
    { label: m("cardActions"), value: String(app.actions.length) },
    { label: m("cardRuns"), value: String(app.runsToday) },
  ];
}
