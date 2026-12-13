// App space type: the owner's page in a sandboxed frame, and what the app can do.
// The frame's other end is the bridge in src/spaces/app/routes.ts; strings come from src/spaces/app/text.ts.
import { $, api, esc, t, th, toast, tool } from "../lib.js";

const m = (key, vars) => t(`types.app.${key}`, vars);
const mh = (key, vars) => th(`types.app.${key}`, vars);

/** Requests one page may have open at once; a runaway loop fails instead of flooding the API. */
const MAX_OPEN = 20;

export function setup(ctx) {
  ctx.setSubtitle(m("title"));
}

const load = (spaceId) => tool(spaceId, "list_actions");

function aboutHtml(app, isOwner) {
  if (!app.version) return `<section class="card stack-sm"><h2 style="margin:0">${mh("emptyTitle")}</h2><p class="muted" style="margin:0">${mh(isOwner ? "emptyOwner" : "emptyMember")}</p></section>`;
  const rows = app.actions
    .map((a) => `<div class="list-row divided"><span class="text"><span class="title">${esc(a.name)}</span><span class="meta" style="white-space:normal">${esc(a.description)}</span>${a.hosts?.length ? `<span class="meta" style="white-space:normal">${mh("contacts", { hosts: a.hosts.join(", ") })}</span>` : ""}</span></div>`)
    .join("");
  return `<section class="card stack-sm">
    <div><h2 style="margin:0">${mh("actions")}</h2><p class="small muted" style="margin:0">${mh("actionsHint")}</p></div>
    <div class="list">${rows || `<div class="list-empty">${mh("noActions")}</div>`}</div>
    ${!app.pageVersion && isOwner ? `<p class="small muted" style="margin:0">${mh("noPageOwner")}</p>` : ""}
    <p class="small muted" style="margin:0">${mh("version", { version: app.version })} · ${mh("runs", { runs: app.runsToday, limit: app.runsPerDay })}</p>
  </section>`;
}

/** Answers the page's requests with this space's tools, as the signed-in member. Nothing else is reachable from it. */
function connect(frame, spaceId) {
  let open = 0;
  let seq = null;
  const send = (message) => frame.contentWindow?.postMessage(message, "*");
  const seen = (stateSeq) => {
    const changed = seq !== null && stateSeq > seq;
    seq = Math.max(seq ?? 0, stateSeq);
    if (changed) send({ app: "change" });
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
      seen(stateSeq);
    } catch (error) {
      send({ app: "reply", id, ok: false, error: error?.message ?? String(error) });
    } finally {
      open--;
    }
  });
  return { seen };
}

function renderHome(ctx) {
  const isOwner = ctx.you.role === "owner";
  ctx.root.innerHTML = `<div class="stack">
    <div class="page-head"><div><h1>${esc(ctx.space.name)}</h1></div></div>
    <div id="app-page"></div>
    <div id="app-about" style="max-width:760px"><div class="skeleton" style="height:120px"></div></div>
  </div>`;
  let shown = 0;
  let page = null;
  return {
    async refresh() {
      const app = await load(ctx.spaceId);
      $("#app-about").innerHTML = aboutHtml(app, isOwner);
      if (app.pageVersion && !shown) {
        const frame = document.createElement("iframe");
        // Never allow-same-origin: with it the owner's code would act as the member, in all their spaces.
        frame.setAttribute("sandbox", "allow-scripts allow-forms");
        frame.title = ctx.space.name;
        frame.className = "app-frame";
        shown = app.pageVersion;
        frame.srcdoc = (await api(`/api/spaces/${ctx.spaceId}/app/page`)).html;
        page = connect(frame, ctx.spaceId);
        $("#app-page").replaceChildren(frame);
      } else if (app.pageVersion > shown) {
        // Not reloaded by itself: the member may be typing.
        shown = app.pageVersion;
        toast(m("newVersion"), { action: m("reload"), onAction: ctx.reload, timeout: 25_000 });
      }
      page?.seen(app.stateSeq);
    },
  };
}

export const views = { home: renderHome };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId) {
  const app = await load(spaceId);
  return [
    { label: m("cardActions"), value: String(app.actions.length) },
    { label: m("cardRuns"), value: String(app.runsToday) },
  ];
}
