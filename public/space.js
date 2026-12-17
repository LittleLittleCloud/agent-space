// Space pages: loads the space, renders the platform views (activity, family & settings) and hands
// "home" and the type's own views to public/types/<type>.js.
import {
  $, $$, api, avatarClass, choiceGroup, confirmDialog, copyText, dateOf, dayLabel, esc, icon, initial, roleName, spaceNow, t, th, toast, toastError,
} from "./lib.js";

const ROLE_RANK = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role, min) => ROLE_RANK[role] >= ROLE_RANK[min];
const LANGUAGE_NAMES = { "zh-CN": "中文", en: "English" };
const hhmm = (m) => (m === null || m === undefined ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const minutes = (value) => (value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) : null);

export async function start() {
  const root = $("#space");
  const { spaceId, view } = document.body.dataset;
  let detail;
  try {
    detail = await api(`/api/spaces/${spaceId}`);
  } catch (error) {
    root.removeAttribute("aria-busy");
    root.innerHTML = `<section class="card stack" style="max-width:480px;margin:32px auto"><h1>${th("space.unavailable")}</h1><p>${esc(error.message)}</p>
      <a class="btn secondary" href="/spaces">${th("space.backToSpaces")}</a></section>`;
    return;
  }
  const ctx = {
    spaceId,
    detail,
    space: detail.space,
    you: detail.you,
    root,
    setSubtitle(text) {
      const sub = $("#space-sub");
      if (sub && text) sub.textContent = text;
    },
    reload: () => location.reload(),
  };

  let current;
  const typeModule = await import(`./types/${detail.space.type}.js`).catch(() => null);
  ctx.typeModule = typeModule;
  typeModule?.setup?.(ctx);
  if (view === "activity") current = renderActivity(ctx);
  else if (view === "settings") current = renderSettings(ctx);
  else if (typeModule?.views?.[view]) current = typeModule.views[view](ctx);
  else root.innerHTML = `<p class="card muted">${th("space.noView")}</p>`;
  root.removeAttribute("aria-busy");

  // Sync through the space: re-read periodically and whenever the tab regains focus.
  const refresh = () => current?.refresh?.().catch(() => {});
  refresh();
  // A tab nobody looks at costs nothing; it catches up when it is shown again.
  setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && refresh());
}

// Activity -------------------------------------------------------------------------

function renderActivity(ctx) {
  ctx.root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><h1>${th("activity.title")}</h1></div>
    <section class="card flush"><div class="list" id="activity"><div class="list-empty">${th("common.loading")}</div></div></section>
  </div>`;
  return {
    async refresh() {
      const { items } = await api(`/api/spaces/${ctx.spaceId}/activity`);
      const tz = ctx.space.timezone;
      const today = dateOf(spaceNow(tz));
      const local = (at) => {
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
            .formatToParts(new Date(at))
            .map((p) => [p.type, p.value]),
        );
        return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
      };
      let lastDay = null;
      const rows = [];
      for (const a of [...items].sort((x, y) => y.seq - x.seq)) {
        const at = local(a.at);
        const day = dateOf(at);
        if (day !== lastDay) {
          rows.push(`<div class="list-group">${esc(dayLabel(day, today))}</div>`);
          lastDay = day;
        }
        const who = a.actor ?? "—";
        rows.push(`<div class="list-row">
          <span class="avatar sm ${avatarClass(who)}" aria-hidden="true">${esc(initial(who))}</span>
          <span class="text"><span>${esc(a.summary)}</span><span class="meta">${th("activity.via", { via: a.via })}</span></span>
          <span class="time">${esc(at.slice(11))}</span></div>`);
      }
      $("#activity").innerHTML = rows.length ? rows.join("") : `<div class="list-empty">${th("space.noActivity")}</div>`;
    },
  };
}

// Members & settings ------------------------------------------------------------------

function renderSettings(ctx) {
  const { space, you } = ctx;
  const isAdmin = atLeast(you.role, "admin");
  // A type can add its own rows (its settings) through settingsSection(ctx) → { html, wire(root) }.
  let typeSection = null;
  const render = (detail) => {
    const { members, invitations, notifications, mcp } = detail;
    typeSection = ctx.typeModule?.settingsSection?.(ctx) || null;
    const canManage = (m) => isAdmin && m.userId !== you.userId && m.role !== "owner" && (you.role === "owner" || !atLeast(m.role, "admin"));
    const assignable = ["member", "viewer", ...(you.role === "owner" ? ["admin"] : [])];
    const memberRows = members
      .map(
        (m) => `<div class="list-row divided" data-user="${esc(m.userId)}">
          <span class="avatar sm ${avatarClass(m.displayName)}" aria-hidden="true">${esc(initial(m.displayName))}</span>
          <span class="text"><span class="title">${m.userId === you.userId ? th("family.you", { name: m.displayName }) : esc(m.displayName)}</span><span class="meta">${esc(m.email ?? "")}</span></span>
          ${
            canManage(m)
              ? `<select class="input sm" data-role aria-label="${th("family.roleOf", { name: m.displayName })}">${assignable
                  .map((r) => `<option value="${r}" ${r === m.role ? "selected" : ""}>${esc(roleName(r))}</option>`)
                  .join("")}</select>
                 <button type="button" class="icon-btn plain" data-remove aria-label="${th("family.removeOf", { name: m.displayName })}">${icon("trash", 18)}</button>`
              : `<span class="pill">${esc(roleName(m.role))}</span>`
          }</div>`,
      )
      .join("");
    const inviteRows = invitations
      .map(
        (i) => `<div class="list-row divided" data-invitation="${esc(i.id)}">
          <span class="avatar sm pending" aria-hidden="true">${icon("clock", 16)}</span>
          <span class="text"><span class="title">${th("family.pendingName", { name: i.displayName ?? i.email ?? "—" })}</span>
            <span class="meta">${esc(roleName(i.role))} · ${th("family.expires", { date: new Date(i.expiresAt).toLocaleDateString() })}</span></span>
          <button type="button" class="btn sm ghost" data-revoke-invite>${th("family.revoke")}</button></div>`,
      )
      .join("");
    const reminderKinds = detail.type.reminderKinds ?? [];
    const scopeButton = (url, label, checked) =>
      `<button type="button" role="radio" aria-checked="${checked}" data-mcp-url="${esc(url)}">${th(label)}</button>`;
    ctx.root.innerHTML = `<div class="stack">
      <div class="page-head"><div class="h1row"><h1>${th("family.title")}</h1><span class="pill">${th("family.youAre", { role: roleName(you.role) })}</span></div></div>
      <div class="cols">
        <div class="main stack">
          <h2 class="group-title">${th("family.members", { n: members.length })}</h2>
          <section class="card flush">
            <div class="list">${memberRows}${inviteRows}</div>
            ${
              isAdmin
                ? `<details id="invite-panel"><summary class="add-row">${icon("plus", 18)}${th("family.invite")}</summary>
                    <form id="invite" class="inline-form" style="margin:0 18px 14px">
                      <label class="field">${th("family.inviteName")}<input name="displayName" maxlength="40" placeholder="${th("family.inviteNamePlaceholder")}" /></label>
                      <label class="field" style="flex-grow:2">${th("family.inviteEmail")}<input name="email" type="email" placeholder="${th("family.inviteEmailPlaceholder")}" /></label>
                      <label class="field" style="flex:0 1 120px">${th("family.inviteRole")}
                        <select name="role">${["member", "viewer", "admin"].map((r) => `<option value="${r}">${esc(roleName(r))}</option>`).join("")}</select></label>
                      <button type="submit" class="btn">${th("family.inviteCreate")}</button>
                    </form></details>`
                : ""
            }
          </section>
        </div>
        <div class="side stack">
          <div class="spread"><h2 class="group-title">${th("family.agents")}</h2><a class="small" href="/agents" style="margin-top:14px">${th("family.manage")}</a></div>
          <section class="card stack-sm">
            ${
              mcp.root
                ? `<div class="seg block" role="radiogroup" aria-label="${th("family.agents")}" id="mcp-scope">
              ${scopeButton(mcp.space, "family.scopeSpace", true)}${scopeButton(mcp.root, "family.scopeAll", false)}
            </div>`
                : ""
            }
            <div class="copybox"><code id="mcp-url">${esc(mcp.space)}</code><button type="button" class="btn sm" id="mcp-copy" data-copy="${esc(mcp.space)}">${th("common.copy")}</button></div>
            <div class="list" id="my-agents"></div>
          </section>

          <h2 class="group-title">${th("family.notifications")}</h2>
          <section class="card flush">
            <div class="setting-row">
              <span class="text"><span class="title">${th("family.notifyWhen")}</span><span class="meta" id="push-hint" hidden>${t("family.pushHint")}</span></span>
              <button type="button" class="switch" role="switch" id="notify-enabled" aria-checked="${notifications.enabled}" aria-label="${th("family.notifyWhen")}"></button>
            </div>
            <form class="setting-row" id="quiet">
              <span class="text"><span class="title">${th("family.quiet")}</span></span>
              <span class="row" style="flex-wrap:nowrap">
                <input class="input sm" type="time" name="quietStart" value="${hhmm(notifications.quietStart)}" aria-label="${th("family.quietFrom")}" />
                –
                <input class="input sm" type="time" name="quietEnd" value="${hhmm(notifications.quietEnd)}" aria-label="${th("family.quietTo")}" />
              </span>
            </form>
          </section>
          ${
            reminderKinds.length
              ? `<h2 class="group-title">${th("family.reminders")}</h2>
                <section class="card flush">${reminderKinds
                  .map(
                    (k) => `<div class="setting-row">
                      <span class="text"><span class="title">${esc(k.label)}</span></span>
                      <button type="button" class="switch" role="switch" data-reminder-kind="${esc(k.id)}" aria-checked="${notifications.reminderKinds?.[k.id] !== false}" aria-label="${esc(k.label)}"></button>
                    </div>`,
                  )
                  .join("")}</section>`
              : ""
          }

          ${typeSection?.html ?? ""}

          <h2 class="group-title">${th("family.space")}</h2>
          <section class="card flush">
            ${
              isAdmin
                ? `<div class="setting-row"><span class="text"><span class="title">${th("family.language")}</span></span>
                    <select class="input sm" id="space-locale" aria-label="${th("family.language")}">${Object.entries(LANGUAGE_NAMES)
                      .map(([value, name]) => `<option value="${value}" ${value === space.locale ? "selected" : ""}>${name}</option>`)
                      .join("")}</select></div>`
                : ""
            }
            <div class="setting-row"><span class="text"><span class="title">${th("family.default")}</span><span class="meta">${th("family.defaultHint")}</span></span>
              <button type="button" class="btn sm secondary" id="make-default">${th("family.makeDefault")}</button></div>
          </section>
          <section class="card flush danger-card">
            ${
              you.role === "owner"
                ? `<div class="setting-row"><span class="text"><span class="title">${th("family.deleteTitle")}</span></span>
                    <button type="button" class="btn sm danger" id="delete-space">${th("family.deleteAction")}</button></div>`
                : `<div class="setting-row"><span class="text"><span class="title">${th("family.leave")}</span></span>
                    <button type="button" class="btn sm danger" id="leave">${th("family.leaveAction")}</button></div>`
            }
          </section>
        </div>
      </div>
    </div>`;
    wire(detail);
  };

  const reloadDetail = async () => render(await api(`/api/spaces/${ctx.spaceId}`));

  const wire = (detail) => {
    const root = ctx.root;
    $$("[data-user]", root).forEach((row) => {
      const name = detail.members.find((m) => m.userId === row.dataset.user)?.displayName ?? "";
      $("[data-role]", row)?.addEventListener("change", async (e) => {
        try {
          await api(`/api/spaces/${ctx.spaceId}/members/${row.dataset.user}`, { method: "PATCH", body: { role: e.target.value } });
          toast(t("common.saved"), { timeout: 2500 });
        } catch (error) {
          toastError(error);
          reloadDetail();
        }
      });
      $("[data-remove]", row)?.addEventListener("click", async () => {
        if (!(await confirmDialog({ title: t("family.removeTitle", { name }), body: t("space.removeConfirm"), confirmLabel: t("space.remove"), danger: true }))) return;
        await api(`/api/spaces/${ctx.spaceId}/members/${row.dataset.user}`, { method: "DELETE", body: {} }).catch(toastError);
        reloadDetail();
      });
    });
    $$("[data-invitation]", root).forEach((row) =>
      $("[data-revoke-invite]", row).addEventListener("click", async () => {
        await api(`/api/spaces/${ctx.spaceId}/invitations/${row.dataset.invitation}`, { method: "DELETE", body: {} }).catch(toastError);
        reloadDetail();
      }),
    );
    $("#invite")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      try {
        const invite = await api(`/api/spaces/${ctx.spaceId}/invitations`, {
          method: "POST",
          body: { role: data.get("role"), displayName: data.get("displayName") || undefined, email: data.get("email") || undefined },
        });
        await reloadDetail();
        copyText(invite.url);
        toast(t("family.inviteReady"), { action: t("common.copy"), onAction: () => copyText(invite.url), timeout: 15000 });
      } catch (error) {
        toastError(error);
      }
    });
    const enabled = $("#notify-enabled");
    const quiet = $("#quiet");
    const saveNotifications = async () => {
      const data = new FormData(quiet);
      try {
        await api(`/api/spaces/${ctx.spaceId}/notifications`, {
          method: "PUT",
          body: {
            enabled: enabled.getAttribute("aria-checked") === "true",
            quietStart: minutes(data.get("quietStart")),
            quietEnd: minutes(data.get("quietEnd")),
            reminderKinds: Object.fromEntries($$("[data-reminder-kind]").map((b) => [b.dataset.reminderKind, b.getAttribute("aria-checked") === "true"])),
          },
        });
        toast(t("common.saved"), { timeout: 2500 });
      } catch (error) {
        toastError(error);
      }
    };
    enabled.addEventListener("click", () => {
      enabled.setAttribute("aria-checked", String(enabled.getAttribute("aria-checked") !== "true"));
      saveNotifications();
    });
    quiet.addEventListener("change", saveNotifications);
    $$("[data-reminder-kind]").forEach((b) =>
      b.addEventListener("click", () => {
        b.setAttribute("aria-checked", String(b.getAttribute("aria-checked") !== "true"));
        saveNotifications();
      }),
    );
    $("#space-locale")?.addEventListener("change", async (e) => {
      await api(`/api/spaces/${ctx.spaceId}`, { method: "PATCH", body: { locale: e.target.value } })
        .then(() => toast(t("common.saved"), { timeout: 2500 }))
        .catch(toastError);
    });
    $("#make-default").addEventListener("click", async (e) => {
      await api(`/api/spaces/${ctx.spaceId}/default`, { method: "PUT", body: {} }).catch(toastError);
      e.target.textContent = t("family.isDefault");
      e.target.disabled = true;
    });
    $("#leave")?.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: t("family.leave"), body: t("space.leaveConfirm"), confirmLabel: t("family.leave"), danger: true }))) return;
      await api(`/api/spaces/${ctx.spaceId}/members/${you.userId}`, { method: "DELETE", body: {} }).catch(toastError);
      location.href = "/spaces";
    });
    $("#delete-space")?.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: t("family.delete"), body: t("family.deleteConfirm", { space: space.name }), confirmLabel: t("common.delete"), danger: true }))) return;
      try {
        await api(`/api/spaces/${ctx.spaceId}`, { method: "DELETE", body: {} });
        location.href = "/spaces";
      } catch (error) {
        toastError(error);
      }
    });
    $$("#mcp-scope [data-mcp-url]", root).forEach((b) =>
      b.addEventListener("click", () => {
        $$("#mcp-scope [data-mcp-url]", root).forEach((other) => other.setAttribute("aria-checked", String(other === b)));
        $("#mcp-url", root).textContent = b.dataset.mcpUrl;
        $("#mcp-copy", root).dataset.copy = b.dataset.mcpUrl;
      }),
    );
    // Only nag about push when this device is not subscribed.
    (async () => {
      const registration = await navigator.serviceWorker?.getRegistration("/sw.js").catch(() => null);
      const subscription = await registration?.pushManager?.getSubscription().catch(() => null);
      const hint = $("#push-hint", root);
      if (hint) hint.hidden = Boolean(subscription);
    })();
    typeSection?.wire?.(root);
    loadMyAgents();
  };

  /** The viewer's own agent connections that reach this space. */
  const loadMyAgents = async () => {
    const list = $("#my-agents");
    if (!list) return;
    const { connections } = await api("/api/connections").catch(() => ({ connections: [] }));
    const mine = connections.filter((c) => !c.spaceId || c.spaceId === ctx.spaceId);
    list.innerHTML = mine
      .map(
        (c) => `<div class="spread" style="padding:8px 0;border-top:1px solid var(--line-soft)">
          <strong style="font-size:14px">${esc(c.clientName)}</strong>
          <span class="pill">${c.spaceId ? th("family.agentSpace") : th("family.agentAll")}</span></div>`,
      )
      .join("");
  };

  render(ctx.detail);
  return {};
}

export { choiceGroup };
