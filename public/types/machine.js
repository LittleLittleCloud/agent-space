// Machine space type: the computers in the space, pairing new ones and their container settings.
// Loaded by public/space.js; strings come from src/spaces/machine/ui-messages.ts.
import { $, MINUTE, ago, api, confirmDialog, copyText, esc, icon, openSheet, t, th, toast, toastError } from "../lib.js";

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

function machineCard(machine, isOwner, connector) {
  const state = stateOf(machine);
  const host = machine.host ? [machine.host.hostname, machine.host.os, machine.host.arch].filter(Boolean).join(" · ") : "";
  const dot = state.tone === "on" ? "var(--ok, #2f9e44)" : "var(--ink-3, #999)";
  const toggles = isOwner && machine.paired
    ? `<div class="setting-row">
        <span class="text"><span class="title">${mh("network")}</span><span class="meta">${mh("networkHint")}</span></span>
        <button type="button" class="switch" role="switch" data-setting="network" aria-checked="${machine.settings.network}" aria-label="${mh("network")}"></button>
      </div>
      <div class="setting-row">
        <span class="text"><span class="title">${mh("gpu")}</span><span class="meta">${mh("gpuHint")}</span></span>
        <button type="button" class="switch" role="switch" data-setting="gpu" aria-checked="${machine.settings.gpu}" aria-label="${mh("gpu")}"></button>
      </div>`
    : "";
  const actions = isOwner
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
      : machine.paired && isOwner ? `<p class="small muted" style="margin:0">${mh("sharesHint")}</p><div class="copybox"><code>${esc(connector)} share &lt;folder&gt;</code></div>` : ""}
    ${toggles}
    ${actions}
  </section>`;
}

function showPairing(name, pairing) {
  openSheet({
    title: m("pairTitle", { name }),
    body: `<p>${mh("pairIntro")}</p>
      <div class="copybox"><code>${esc(pairing.command)}</code><button type="button" class="btn sm" data-copy>${th("common.copy")}</button></div>
      <p class="small muted">${mh("pairExpires", { time: timeOf(pairing.expiresAt) })}</p>
      <p class="small muted">${mh("pairAfter")}</p>`,
    submitLabel: m("done"),
    onMount: (dialog) => $("[data-copy]", dialog).addEventListener("click", () => copyText(pairing.command)),
  });
}

function renderHome(ctx) {
  const { spaceId, you, root } = ctx;
  const isOwner = you.role === "owner";
  root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><div><h1>${mh("title")}</h1><p class="sub">${mh("subtitle")}</p></div>
      ${isOwner ? `<button type="button" class="btn" id="m-add">${icon("plus", 18)} ${mh("add")}</button>` : ""}</div>
    <div class="stack" id="m-list"><div class="skeleton" style="height:120px"></div></div>
    <section class="card stack-sm"><h2 class="section-title" style="margin:0">${mh("agentsTitle")}</h2><p class="small muted" style="margin:0">${mh("agentsBody")}</p></section>
  </div>`;

  let machines = [];
  const refresh = async () => {
    const data = await api(`/api/spaces/${spaceId}/machines`);
    machines = data.machines;
    $("#m-list").innerHTML = machines.length
      ? machines.map((machine) => machineCard(machine, isOwner, data.connector)).join("")
      : `<section class="card list-empty">${mh("none")} ${isOwner ? mh("noneOwner") : mh("noneMember")}</section>`;
  };

  $("#m-add")?.addEventListener("click", () =>
    openSheet({
      title: m("addTitle"),
      body: `<label class="field">${mh("nameLabel")}<input name="name" required maxlength="40" placeholder="${mh("namePlaceholder")}" /></label>`,
      submitLabel: m("createCode"),
      onSubmit: async (form) => {
        const name = new FormData(form).get("name").trim();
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
        await api(path, { method: "PATCH", body: { settings: { [toggle.dataset.setting]: value } } });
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

