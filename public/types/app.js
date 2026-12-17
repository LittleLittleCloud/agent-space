// App space type: home is the owner's page in a sandboxed frame; the Actions tab lists what the app can do.
// The frame's other end is the bridge in src/spaces/app/routes.ts; strings come from src/spaces/app/text.ts.
import { $, api, esc, icon, t, th, toast, toastError, tool } from "../lib.js";

const m = (key, vars) => t(`types.app.${key}`, vars);
const mh = (key, vars) => th(`types.app.${key}`, vars);

/** Requests one page may have open at once; a runaway loop fails instead of flooding the API. */
const MAX_OPEN = 20;
/** A change is announced once the page has had no request open for this long, or after MAX_WAIT at the latest. */
const SETTLE = 150;
const MAX_WAIT = 10_000;
/** Changes pushed by the server reach the page at most this often; the last one always does. */
const PUSH_GAP = 1000;
const PING = 30_000;
const MAX_RETRY = 60_000;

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

const uploadFile = async (spaceId, file) =>
  (await fetchFile(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file })).json();

const load = (spaceId) => tool(spaceId, "list_actions");

/** Nothing published: the owner gets the address to give their agent and an example of what to ask. */
const emptyHtml = (ctx) => {
  if (ctx.you.role !== "owner") return `<section class="card empty-app"><p class="muted" style="margin:0">${mh("emptyMember")}</p></section>`;
  const url = ctx.detail?.mcp?.space ?? "";
  const prompt = m("emptyPrompt").replace(/^[“"]|[”"]$/g, "");
  return `<section class="card stack empty-app">
    <span class="dot lg k-diaper">${icon("app", 22)}</span>
    <h2 style="margin:0">${mh("emptyTitle")}</h2>
    <button type="button" class="btn" data-copy="${esc(url)}">${icon("copy", 18)} ${mh("emptyCopyUrl")}</button>
    <div class="prompt">${icon("chat", 18)}<span class="grow">${mh("emptyPrompt")}</span><button type="button" class="btn sm ghost" data-copy="${esc(prompt)}">${th("common.copy")}</button></div>
  </section>`;
};

/** For the owner: the page has a draft to look at. */
const draftHtml = (ctx) =>
  `<section class="card spread"><span>${mh("draftWaiting")}</span><a class="btn sm" href="/spaces/${ctx.spaceId}?draft">${mh("draftOpen")}</a></section>`;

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
      const { blobId, kind, mime, bytes, width, height } = await uploadFile(spaceId, file);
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

/**
 * Calls `onSeq` with the state's number soon after anyone changed it. Connected only while the tab is visible.
 * Whatever goes wrong here, the 30-second refresh in space.js still finds the change.
 */
function live(spaceId, onSeq) {
  let ws = null;
  let retry = 0;
  let retryTimer;
  let over = false;
  let gap = null;
  let latest = null;
  const deliver = () => {
    gap = null;
    if (latest === null) return;
    const seq = latest;
    latest = null;
    gap = setTimeout(deliver, PUSH_GAP);
    onSeq(seq);
  };
  const open = () => {
    clearTimeout(retryTimer);
    if (ws || over || document.visibilityState !== "visible") return;
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/spaces/${spaceId}/app/live`);
    ws = socket;
    let answered = true;
    // Keeps the connection from being dropped as idle, and notices one that died silently.
    const ping = setInterval(() => {
      if (!answered) return lost();
      answered = false;
      if (socket.readyState === WebSocket.OPEN) socket.send("ping");
    }, PING);
    const lost = (event) => {
      clearInterval(ping);
      if (ws !== socket) return;
      ws = null;
      socket.close();
      // No longer a member, or the space is gone.
      if (event?.code === 4003) over = true;
      // Spread out: a deploy cuts everyone off at the same moment.
      const wait = Math.min(MAX_RETRY, 1000 * 2 ** retry++) * (0.5 + Math.random() / 2);
      if (!over) retryTimer = setTimeout(open, wait);
    };
    socket.addEventListener("close", lost);
    socket.addEventListener("message", ({ data }) => {
      answered = true;
      if (data === "pong") return;
      retry = 0;
      latest = JSON.parse(data).stateSeq;
      if (gap === null) deliver();
    });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") return open();
    clearTimeout(retryTimer);
    const socket = ws;
    ws = null;
    socket?.close();
  });
  open();
}

/** Puts the page into a frame and connects it. */
function mount(ctx, { html, styled }) {
  const frame = document.createElement("iframe");
  // Never allow-same-origin: with it the owner's code would act as the member, in all their spaces.
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.title = ctx.space.name;
  frame.className = "app-frame";
  // Same background as the page will have, so nothing flashes before it is drawn.
  if (styled) frame.style.background = "var(--bg)";
  frame.srcdoc = html;
  const page = connect(frame, ctx.spaceId);
  live(ctx.spaceId, page.seen);
  return { frame, page };
}

/** The owner's look at a page that is not live yet (/spaces/:id?draft), with the button that makes it so. */
function renderDraft(ctx) {
  const live = `/spaces/${ctx.spaceId}`;
  let shown = 0;
  let told = 0;
  let page = null;
  return {
    async refresh() {
      const app = await load(ctx.spaceId);
      if (!shown && !app.draft) {
        ctx.root.innerHTML = `<div class="stack"><section class="card spread"><span>${mh("draftGone")}</span><a class="btn sm" href="${live}">${mh("toLive")}</a></section></div>`;
      } else if (!shown) {
        const draft = await api(`/api/spaces/${ctx.spaceId}/app/page?draft`);
        shown = told = draft.draft;
        const mounted = mount(ctx, draft);
        page = mounted.page;
        const bar = document.createElement("div");
        bar.className = "app-draft";
        bar.innerHTML = `<span class="small grow">${mh("draftNote")}</span><button type="button" class="btn sm">${mh("draftPublish")}</button>`;
        const button = bar.querySelector("button");
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            // This number, so a newer draft the owner has not seen is refused.
            await tool(ctx.spaceId, "publish_draft", { draft: shown });
            location.replace(live);
          } catch (error) {
            button.disabled = false;
            toastError(error);
          }
        });
        ctx.root.replaceChildren(bar, mounted.frame);
      } else if (app.draft !== told) {
        told = app.draft;
        toast(m(app.draft ? "draftNew" : "draftGone"), { action: m("reload"), onAction: ctx.reload, timeout: 25_000 });
      }
      page?.seen(app.stateSeq);
    },
  };
}

/** The app fills the page (see "App spaces" in styles.css), so there is no heading of ours above it. */
function renderHome(ctx) {
  if (ctx.you.role === "owner" && new URLSearchParams(location.search).has("draft")) return renderDraft(ctx);
  let shown = 0;
  let page = null;
  return {
    async refresh() {
      const app = await load(ctx.spaceId);
      if (!app.pageVersion) {
        ctx.root.innerHTML = `<div class="stack">${app.draft ? draftHtml(ctx) : ""}${emptyHtml(ctx)}</div>`;
      } else if (!shown) {
        shown = app.pageVersion;
        const mounted = mount(ctx, await api(`/api/spaces/${ctx.spaceId}/app/page`));
        page = mounted.page;
        ctx.root.replaceChildren(mounted.frame);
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
    <div id="app-draft"></div>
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
      $("#app-draft").innerHTML = app.draft ? draftHtml(ctx) : "";
      $("#actions").innerHTML = rows.join("") || `<div class="list-empty">${mh("noActions")}</div>`;
      $("#app-usage").textContent = `${m("version", { version: app.version })} · ${m("runs", { runs: app.runsToday, limit: app.runsPerDay })}`;
    },
  };
}

export const views = { home: renderHome, actions: renderActions };

/** The owner picks which of their connections the code may use (#129). */
const servicesHtml = `<h2 class="group-title">${mh("servicesTitle")}</h2>
  <p class="small muted" style="margin:0">${mh("servicesHint")}</p>
  <section class="card flush"><div id="app-services" class="list"><div class="list-empty">…</div></div></section>`;

async function wireServices(ctx, root) {
  const list = $("#app-services", root);
  const path = `/api/spaces/${ctx.spaceId}/service-connections`;
  const { connections, allowed } = await api(path);
  if (!connections.length) {
    list.innerHTML = `<div class="list-empty">${mh("servicesNone")} <a href="/settings">${mh("servicesManage")}</a></div>`;
    return;
  }
  list.innerHTML = connections
    .map(
      (c) => `<label class="setting-row"><input type="checkbox" value="${esc(c.id)}" ${allowed.includes(c.id) ? "checked" : ""} />
        <span class="text grow"><span class="title"><code>${esc(c.name)}</code></span><span class="meta">${esc([c.hosts.join(", "), c.account].filter(Boolean).join(" · "))}</span></span></label>`,
    )
    .join("");
  list.addEventListener("change", async () => {
    const ids = [...list.querySelectorAll("input:checked")].map((box) => box.value);
    try {
      await api(path, { method: "PUT", body: { ids } });
      toast(m("servicesSaved"));
    } catch (error) {
      toastError(error);
    }
  });
}

/** Admins can change the icon next to the app's name (the same as the set_icon tool); the owner also picks connections. */
export function settingsSection(ctx) {
  if (!["owner", "admin"].includes(ctx.you.role)) return null;
  const { icon } = ctx.detail;
  const owner = ctx.you.role === "owner";
  return {
    html: `${owner ? servicesHtml : ""}<h2 class="group-title">${mh("title")}</h2>
      <section class="card flush">
        <div class="setting-row">
          ${icon ? `<span class="dot lg own"><img src="${esc(icon)}" alt="" /></span>` : ""}
          <span class="text grow"><span class="title">${mh("iconTitle")}</span><span class="meta">${mh("iconHint")}</span></span>
          <span class="row" style="flex-shrink:0;justify-content:flex-end">
            <button type="button" class="btn sm secondary" id="app-icon-choose">${mh(icon ? "iconChange" : "iconChoose")}</button>
            ${icon ? `<button type="button" class="btn sm ghost" id="app-icon-remove">${mh("iconRemove")}</button>` : ""}
          </span>
          <input type="file" id="app-icon-file" accept="image/jpeg,image/png,image/webp,image/heic" hidden />
        </div>
      </section>`,
    wire(root) {
      if (owner) wireServices(ctx, root).catch(toastError);
      const choose = $("#app-icon-choose", root);
      const remove = $("#app-icon-remove", root);
      const input = $("#app-icon-file", root);
      const change = async (makeInput) => {
        choose.disabled = true;
        if (remove) remove.disabled = true;
        try {
          await tool(ctx.spaceId, "set_icon", await makeInput());
          // The menus, drawn by the server, show it too.
          location.reload();
        } catch (error) {
          choose.disabled = false;
          if (remove) remove.disabled = false;
          toastError(error);
        }
      };
      choose.addEventListener("click", () => input.click());
      input.addEventListener("change", () => {
        const [file] = input.files;
        input.value = "";
        if (file) change(async () => ({ fileId: (await uploadFile(ctx.spaceId, file)).blobId }));
      });
      remove?.addEventListener("click", () => change(() => ({ remove: true })));
    },
  };
}

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId) {
  const app = await load(spaceId);
  return [
    { label: m("cardActions"), value: String(app.actions.length) },
    { label: m("cardRuns"), value: String(app.runsToday) },
  ];
}
