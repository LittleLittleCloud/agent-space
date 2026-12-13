// Machine space type: the computers in the space, pairing new ones, and the settings each computer chose (read-only here).
// Loaded by public/space.js; strings come from src/spaces/machine/ui-messages.ts.
import { $, MINUTE, ago, api, confirmDialog, esc, icon, openSheet, t, th, toast, toastError } from "../lib.js";

const m = (key, vars) => t(`types.machine.${key}`, vars);
const mh = (key, vars) => th(`types.machine.${key}`, vars);

export function setup(ctx) {
  ctx.setSubtitle(m("title"));
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function stateOf(machine) {
  if (!machine.paired) {
    const expired = !machine.pairingExpiresAt || machine.pairingExpiresAt < Date.now();
    return { tone: "", label: expired ? mh("expired") : mh("waiting") };
  }
  if (machine.online) return { tone: "on", label: mh("online") };
  const seen = machine.lastSeenAt ? ` · ${mh("lastSeen", { when: ago((Date.now() - machine.lastSeenAt) / MINUTE) })}` : "";
  return { tone: "off", label: mh("offline") + seen };
}

/** True when version a is older than b ("0.8.1" < "0.9.0"); a pre-release such as "0.0.0-dev" counts as older. */
export function olderVersion(a, b) {
  if (!a || !b) return false;
  const parts = (v) => v.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return a.includes("-") && !b.includes("-");
}

function machineCard(machine, canManage, connector) {
  const state = stateOf(machine);
  const host = machine.host ? [machine.host.hostname, machine.host.os, machine.host.arch].filter(Boolean).join(" · ") : "";
  const dot = state.tone === "on" ? "var(--ok, #2f9e44)" : "var(--ink-3, #999)";
  // Settings are chosen at the computer (msc set, msc allow shell) and reported by msc; the card only shows them.
  const settings = machine.host?.settings ?? machine.settings;
  const direct = settings.backend === "host";
  const windows = /windows/i.test(machine.host?.os ?? "");
  const chip = (title, value, on = false) => `<span class="chip${on ? " ok" : ""}">${title} <strong>${value}</strong></span>`;
  const toggle = (title, on) => chip(title, mh(on ? "on" : "off"), on);
  // Computer and browser use: turned on only at the computer (msc allow computer|browser); msc reports them.
  // Connectors before computer use existed (0.10) or before the native msc can't say: shown as unknown, not off.
  const knowsCapabilities = Boolean(machine.host?.backends) && !olderVersion(machine.host?.connectorVersion, "0.10.0");
  const capability = (title, where) =>
    !knowsCapabilities ? chip(title, mh("unknown")) : where === "vm" ? chip(title, mh("onInVm"), true) : where === "host" ? chip(title, mh("onHere"), true) : toggle(title, false);
  const chips = machine.paired
    ? [
        chip(mh("commands"), direct ? mh(windows ? "commandsDirectPwsh" : "commandsDirect") : mh("commandsContainer")),
        ...(direct ? [] : [toggle(mh("network"), settings.network), toggle(mh("gpu"), settings.gpu)]),
        ...(machine.host ? [capability(mh("computerUse"), machine.host.computer), capability(mh("browserUse"), machine.host.browser)] : []),
      ]
    : [];
  const lines = [
    host && esc(host),
    machine.host?.workspace && mh("folder", { path: machine.host.workspace }),
    machine.host?.shares?.length
      ? `${mh("shares")} ${machine.host.shares.map((s) => `<code>/shares/${esc(s.name)}</code>${s.write ? "" : ` ${mh("readOnly")}`}`).join(", ")}`
      : machine.paired && canManage && `${mh("sharesHint")} <code>${esc(connector.command)} share &lt;folder&gt;</code>`,
    machine.paired && canManage && machine.host && !machine.host.backends
      ? mh("oldConnector")
      : machine.paired && canManage && olderVersion(machine.host?.connectorVersion, connector.latestVersion)
        && `${mh("updateAvailable", { version: connector.latestVersion })} <code>${esc(connector.command)} update</code>`,
  ].filter(Boolean);
  const removeLabel = esc(`${m("remove")} ${machine.name}`);
  const actions = canManage
    ? `<div class="row" style="flex:none">
        ${machine.paired ? "" : `<button type="button" class="btn sm" data-new-code>${mh("newCode")}</button>`}
        <button type="button" class="icon-btn plain" data-remove aria-label="${removeLabel}" title="${removeLabel}">${icon("trash", 16)}</button>
      </div>`
    : "";
  return `<section class="card stack-sm" data-machine="${esc(machine.id)}" style="padding:14px 18px">
    <div class="spread">
      <div class="row" style="min-width:0;gap:2px 10px"><h2 style="margin:0;min-width:0;overflow-wrap:anywhere">${esc(machine.name)}</h2>
        <span class="small muted"><span aria-hidden="true" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${dot};margin-right:6px"></span>${state.label}</span></div>
      ${actions}
    </div>
    ${lines.length ? `<div class="small muted" style="line-height:1.6;overflow-wrap:anywhere">${lines.map((line) => `<div>${line}</div>`).join("")}</div>` : ""}
    ${chips.length ? `<div class="row" style="gap:6px">${chips.join("")}</div>` : ""}
  </section>`;
}

const onWindows = /Win/i.test(navigator.platform || navigator.userAgent);

/** Copy boxes for the macOS/Linux and Windows commands, this browser's platform first (app.js copies [data-copy]). */
function commandBoxes(commands) {
  const boxes = [
    { label: mh("cmdUnix"), command: commands.unix },
    { label: mh("cmdWindows"), command: commands.windows },
  ];
  if (onWindows) boxes.reverse();
  return boxes
    .map((b) => `<p class="small" style="margin:8px 0 4px"><strong>${b.label}</strong></p>
      <div class="copybox wrap"><code>${esc(b.command)}</code><button type="button" class="btn sm" data-copy="${esc(b.command)}">${th("common.copy")}</button></div>`)
    .join("");
}

function downloadLinks(connector) {
  return `<p class="small muted" style="margin:8px 0 0">${mh("downloads")} ${connector.downloads
    .map((d) => `<a href="${esc(d.url)}" rel="nofollow">${esc(d.label)}</a>`)
    .join(" · ")}</p>`;
}

function showPairing(name, pairing) {
  openSheet({
    title: m("pairTitle", { name }),
    body: `<p>${mh("pairIntro")}</p>
      ${commandBoxes(pairing.commands)}
      <p class="small muted">${mh("pairExpires", { time: timeOf(pairing.expiresAt) })}</p>
      <p class="small muted">${mh("pairAfter")}</p>
      ${downloadLinks(pairing.connector)}`,
    submitLabel: m("done"),
  });
}

/** How to start from the computer: install and run `pair`, which shows a code to enter here. */
function connectorCard(connector) {
  return `<section class="card stack-sm"><h2 class="section-title" style="margin:0">${mh("getTitle")}</h2>
    <p class="small muted" style="margin:0">${mh("getBody")}</p>
    ${commandBoxes(connector.install)}
    ${downloadLinks(connector)}
    <p class="small muted" style="margin:0">${mh("getAfter")}</p>
  </section>`;
}

function renderHome(ctx) {
  const { spaceId, you, root } = ctx;
  // Owners and admins manage computers: add, pair, settings, remove.
  const canManage = you.role === "owner" || you.role === "admin";
  root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><div><h1>${mh("title")}</h1><p class="sub">${mh("subtitle")}</p></div>
      ${canManage ? `<button type="button" class="btn" id="m-add">${icon("plus", 18)} ${mh("add")}</button>` : ""}</div>
    <div class="stack" id="m-list"><div class="skeleton" style="height:120px"></div></div>
    <div id="m-connector"></div>
    <section class="card stack-sm"><h2 class="section-title" style="margin:0">${mh("agentsTitle")}</h2><p class="small muted" style="margin:0">${mh("agentsBody")}</p></section>
  </div>`;

  let machines = [];
  let connector = null;
  const refresh = async () => {
    const data = await api(`/api/spaces/${spaceId}/machines`);
    machines = data.machines;
    if (canManage && !connector) {
      $("#m-connector").innerHTML = connectorCard(data.connector);
    }
    connector = data.connector;
    $("#m-list").innerHTML = machines.length
      ? machines.map((machine) => machineCard(machine, canManage, data.connector)).join("")
        // The same for every computer, so it is said once, under the list.
        + (canManage && machines.some((x) => x.paired) ? `<p class="small muted" style="margin:0 4px">${mh("settingsAtComputer")}</p>` : "")
      : `<section class="card list-empty">${mh("none")} ${canManage ? mh("noneOwner") : mh("noneMember")}</section>`;
  };

  $("#m-add")?.addEventListener("click", () =>
    openSheet({
      title: m("addTitle"),
      body: `<label class="field">${mh("nameLabel")}<input name="name" maxlength="40" placeholder="${mh("namePlaceholder")}" /></label>
        <label class="field">${mh("codeLabel")}<input name="code" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" /></label>
        <p class="small muted" style="margin:0">${mh("codeHint")}</p>`,
      submitLabel: m("addSubmit"),
      onSubmit: async (form) => {
        const data = new FormData(form);
        const name = data.get("name").trim();
        const code = data.get("code").trim();
        if (code) {
          const added = await api(`/api/spaces/${spaceId}/machines/claim`, { method: "POST", body: name ? { code, name } : { code } });
          await refresh();
          toast(m("claimed", { name: added.name }));
          return;
        }
        if (!name) throw new Error(m("nameOrCode"));
        const pairing = await api(`/api/spaces/${spaceId}/machines`, { method: "POST", body: { name } });
        await refresh();
        showPairing(name, pairing);
      },
    }),
  );

  $("#m-list").addEventListener("click", async (event) => {
    const card = event.target.closest("[data-machine]");
    if (!card) return;
    const machine = machines.find((x) => x.id === card.dataset.machine);
    const path = `/api/spaces/${spaceId}/machines/${machine.id}`;
    try {
      if (event.target.closest("[data-new-code]")) {
        showPairing(machine.name, await api(`${path}/pairing`, { method: "POST", body: {} }));
        await refresh();
      } else if (event.target.closest("[data-remove]")) {
        const ok = await confirmDialog({ title: m("removeTitle", { name: machine.name }), body: m("removeBody"), confirmLabel: m("remove"), danger: true });
        if (!ok) return;
        await api(path, { method: "DELETE", body: {} });
        toast(m("removed", { name: machine.name }));
        await refresh();
      }
    } catch (error) {
      toastError(error);
      await refresh().catch(() => {});
    }
  });

  return { refresh };
}

export const views = { home: renderHome };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId) {
  const { machines } = await api(`/api/spaces/${spaceId}/machines`);
  return [
    { label: m("cardComputers"), value: String(machines.length) },
    { label: m("cardOnline"), value: String(machines.filter((x) => x.online).length) },
  ];
}

