// App space type: what the app can do. Members run the actions through their agents; the app's own page comes later.
// Loaded by public/space.js; strings come from src/spaces/app/text.ts.
import { $, esc, t, th, tool } from "../lib.js";

const m = (key, vars) => t(`types.app.${key}`, vars);
const mh = (key, vars) => th(`types.app.${key}`, vars);

export function setup(ctx) {
  ctx.setSubtitle(m("title"));
}

const load = (spaceId) => tool(spaceId, "list_actions");

function appHtml(app, isOwner) {
  if (!app.version) return `<section class="card stack-sm"><h2 style="margin:0">${mh("emptyTitle")}</h2><p class="muted" style="margin:0">${mh(isOwner ? "emptyOwner" : "emptyMember")}</p></section>`;
  const rows = app.actions
    .map((a) => `<div class="list-row divided"><span class="text"><span class="title">${esc(a.name)}</span><span class="meta" style="white-space:normal">${esc(a.description)}</span></span></div>`)
    .join("");
  return `<section class="card stack-sm">
    <div><h2 style="margin:0">${mh("actions")}</h2><p class="small muted" style="margin:0">${mh("actionsHint")}</p></div>
    <div class="list">${rows || `<div class="list-empty">${mh("noActions")}</div>`}</div>
    <p class="small muted" style="margin:0">${mh("version", { version: app.version })} · ${mh("runs", { runs: app.runsToday, limit: app.runsPerDay })}</p>
  </section>`;
}

function renderHome(ctx) {
  ctx.root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><div><h1>${esc(ctx.space.name)}</h1></div></div>
    <div id="app-home"><div class="skeleton" style="height:120px"></div></div>
  </div>`;
  return {
    async refresh() {
      $("#app-home").innerHTML = appHtml(await load(ctx.spaceId), ctx.you.role === "owner");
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
