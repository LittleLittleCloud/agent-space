// Machine space type: the computers in the space, pairing new ones and their container settings.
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
  const direct = machine.settings.backend === "host";
  // Offered when the connector can do it (msc 0.10.1+ on macOS and Linux), or to switch back.
  const hostRow = direct || machine.host?.backends?.includes("host")
    ? `<div class="setting-row">
        <span class="text"><span class="title">${mh("hostRun")}</span><span class="meta">${mh("hostRunHint")}</span></span>
        <button type="button" class="switch" role="switch" data-setting="backend" aria-checked="${direct}" aria-label="${mh("hostRun")}"></button>
      </div>`
    : "";
  const containerRows = direct ? "" : `<div class="setting-row">
        <span class="text"><span class="title">${mh("network")}</span><span class="meta">${mh("networkHint")}</span></span>
        <button type="button" class="switch" role="switch" data-setting="network" aria-checked="${machine.settings.network}" aria-label="${mh("network")}"></button>
      </div>
      <div class="setting-row">
        <span class="text"><span class="title">${mh("gpu")}</span><span class="meta">${mh("gpuHint")}</span></span>
        <button type="button" class="switch" role="switch" data-setting="gpu" aria-checked="${machine.settings.gpu}" aria-label="${mh("gpu")}"></button>
      </div>`;
  const toggles = canManage && machine.paired ? containerRows + hostRow : "";
  const actions = canManage
    ? `<div class="form-actions">
        ${machine.paired ? "" : `<button type="button" class="btn sm" data-new-code>${mh("newCode")}</button>`}
        <button type="button" class="btn sm ghost" data-remove>${icon("trash", 16)} ${mh("remove")}</button>
      </div>`
    : "";
  return `<section class="card stack-sm" data-machine="${esc(machine.id)}">
    <div class="spread">
      <div><h2 style="margin:0">${esc(machine.name)}</h2>
        <p class="small muted" style="margin:4px 0 0"><span aria-hidden="true" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${dot};margin-right:6px"></span>${state.label}</p></div>
    </div>
    ${host ? `<p class="small muted" style="margin:0">${esc(host)}</p>` : ""}
    ${machine.host?.workspace ? `<p class="small muted" style="margin:0">${mh("folder", { path: machine.host.workspace })}</p>` : ""}
    ${machine.host?.shares?.length
      ? `<p class="small muted" style="margin:0">${mh("shares")} ${machine.host.shares.map((s) => `<code>/shares/${esc(s.name)}</code>${s.write ? "" : ` ${mh("readOnly")}`}`).join(", ")}</p>`
      : machine.paired && canManage ? `<p class="small muted" style="margin:0">${mh("sharesHint")}</p><div class="copybox"><code>${esc(connector.command)} share &lt;folder&gt;</code></div>` : ""}
    ${machine.paired && canManage && machine.host && !machine.host.backends ? `<p class="small muted" style="margin:0">${mh("oldConnector")}</p>`
      : machine.paired && canManage && olderVersion(machine.host?.connectorVersion, connector.latestVersion)
        ? `<p class="small muted" style="margin:0">${mh("updateAvailable", { version: connector.latestVersion })}</p><div class="copybox"><code>${esc(connector.command)} update</code></div>` : ""}
    ${toggles}
    ${actions}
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
      const toggle = event.target.closest("[data-setting]");
      if (toggle) {
        const value = toggle.getAttribute("aria-checked") !== "true";
        toggle.setAttribute("aria-checked", String(value));
        const setting = toggle.dataset.setting;
        await api(path, { method: "PATCH", body: { settings: { [setting]: setting === "backend" ? (value ? "host" : "docker") : value } } });
        toast(m("saved"), { timeout: 2500 });
        await refresh();
      } else if (event.target.closest("[data-new-code]")) {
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

