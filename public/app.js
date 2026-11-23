// Agent Space web app: progressive enhancement over server-rendered pages.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// i18n: the server inlines the viewer's strings as JSON (see src/ui.tsx).
const I18N = (() => {
  try {
    return JSON.parse($("#i18n")?.textContent ?? "{}");
  } catch {
    return {};
  }
})();
const LOCALE = I18N.locale ?? document.documentElement.lang ?? "en";
const STRINGS = I18N.strings ?? {};
/** t("space.via", { via }) → the template for the viewer's locale with {via} filled in (values are not escaped). */
function t(key, vars = {}) {
  const template = STRINGS[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}
/** Same, with every value HTML-escaped: for building innerHTML. */
const th = (key, vars = {}) => t(key, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, esc(v)])));
const typeT = (type, key, vars) => t(`types.${type}.${key}`, vars);
const typeTh = (type, key, vars) => th(`types.${type}.${key}`, vars);
const roleName = (role) => t(`role.${role}`);
const dateTime = (value) => new Date(value).toLocaleString(LOCALE);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? data?.message ?? t("common.requestFailed", { status: res.status }));
  return data;
}

function status(form, message, isError = false) {
  const el = $(".status", form);
  if (el) {
    el.textContent = message;
    el.classList.toggle("error", isError);
  }
}

function onSubmit(selector, handler) {
  document.querySelectorAll(selector).forEach((form) =>
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submitter = event.submitter;
      try {
        await handler(form, new FormData(form), submitter);
      } catch (error) {
        status(form, error.message, true);
      }
    }),
  );
}

// Language switch: come back to this page after the cookie is set.
document.querySelectorAll(".lang a[href^='/locale/']").forEach((link) => {
  link.href = `${link.getAttribute("href")}?next=${encodeURIComponent(location.pathname + location.search)}`;
});

document.addEventListener("click", async (event) => {
  const action = event.target.closest?.("[data-action]")?.dataset.action;
  if (action === "sign-out") {
    await api("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => {});
    location.href = "/";
  }
});

// Login ------------------------------------------------------------------------

onSubmit('[data-form="magic-link"]', async (form, data) => {
  await api("/api/auth/sign-in/magic-link", { method: "POST", body: { email: data.get("email"), callbackURL: form.dataset.next } });
  status(form, t("login.checkEmail"));
});

onSubmit('[data-form="password"]', async (form, data, submitter) => {
  const signUp = submitter?.value === "sign-up";
  const email = data.get("email");
  await api(signUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password: data.get("password"), ...(signUp ? { name: data.get("name") || email } : {}) },
  });
  location.href = form.dataset.next;
});

// Spaces -------------------------------------------------------------------------

document.querySelectorAll("[data-default-timezone]").forEach((input) => {
  input.value ||= Intl.DateTimeFormat().resolvedOptions().timeZone;
});

onSubmit('[data-form="create-space"]', async (form, data) => {
  const settings = { volumeUnit: data.get("volumeUnit") };
  if (data.get("babyName")) settings.babyName = data.get("babyName");
  const { id } = await api("/api/spaces", {
    method: "POST",
    body: {
      type: data.get("type"),
      name: data.get("name"),
      displayName: data.get("displayName"),
      timezone: data.get("timezone"),
      locale: data.get("locale") || undefined,
      settings,
    },
  });
  location.href = `/spaces/${id}`;
});

onSubmit('[data-form="accept-invite"]', async (form, data) => {
  const { spaceId } = await api(`/api/invitations/${encodeURIComponent(form.dataset.token)}/accept`, {
    method: "POST",
    body: { displayName: data.get("displayName") || undefined },
  });
  location.href = `/spaces/${spaceId}`;
});

// Settings -----------------------------------------------------------------------

async function loadConnections() {
  const list = $("#connections");
  if (!list) return;
  const { connections } = await api("/api/connections");
  list.innerHTML = connections.length
    ? connections
        .map((c) => {
          const scope = c.spaceName ? th("connections.onlySpace", { space: c.spaceName }) : th("connections.allSpaces");
          const used = th("connections.lastUsed", { when: c.lastUsedAt ? dateTime(c.lastUsedAt) : t("connections.never") });
          return `<li><strong>${esc(c.clientName)}</strong> <span class="muted">${scope} · ${used}</span>
          <button type="button" class="secondary small" data-revoke="${esc(c.id)}">${th("connections.revoke")}</button></li>`;
        })
        .join("")
    : `<li class="muted">${th("connections.empty")}</li>`;
  list.querySelectorAll("[data-revoke]").forEach((button) =>
    button.addEventListener("click", async () => {
      await api(`/api/connections/${button.dataset.revoke}`, { method: "DELETE", body: {} });
      loadConnections();
    }),
  );
}

function urlBase64ToUint8Array(base64) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function enablePush() {
  const out = $("#push-status");
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error(t("push.unsupported"));
    const { publicKey } = await api("/api/push/key");
    if (!publicKey) throw new Error(t("push.notConfigured"));
    if ((await Notification.requestPermission()) !== "granted") throw new Error(t("push.denied"));
    const registration = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
    await api("/api/push/subscriptions", { method: "POST", body: subscription.toJSON() });
    out.textContent = t("push.on");
  } catch (error) {
    out.textContent = error.message;
  }
}

async function disablePush() {
  const out = $("#push-status");
  const registration = await navigator.serviceWorker?.getRegistration("/sw.js");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    await api("/api/push/subscriptions", { method: "DELETE", body: { endpoint: subscription.endpoint } });
    await subscription.unsubscribe();
  }
  out.textContent = t("push.off");
}

if (document.body.dataset.page === "settings") {
  loadConnections();
  $('[data-action="enable-push"]')?.addEventListener("click", enablePush);
  $('[data-action="disable-push"]')?.addEventListener("click", disablePush);
}

// Space page ------------------------------------------------------------------

const ROLE_RANK = { viewer: 0, member: 1, admin: 2, owner: 3 };
const atLeast = (role, min) => ROLE_RANK[role] >= ROLE_RANK[min];
const minutes = (hhmm) => (hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) : null);
const hhmm = (m) => (m === null || m === undefined ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const LANGUAGE_NAMES = { "zh-CN": "中文", en: "English" };

async function tool(spaceId, name, input = {}) {
  return api(`/api/spaces/${spaceId}/tools/${name}`, { method: "POST", body: { input, clientRequestId: crypto.randomUUID() } });
}

async function renderSpace() {
  const root = $("#space");
  const spaceId = root.dataset.spaceId;
  let detail;
  try {
    detail = await api(`/api/spaces/${spaceId}`);
  } catch (error) {
    root.innerHTML = `<section class="card narrow"><h1>${th("space.unavailable")}</h1><p>${esc(error.message)}</p></section>`;
    return;
  }
  const { space, you, members, invitations, notifications, mcp } = detail;
  const isAdmin = atLeast(you.role, "admin");
  root.innerHTML = `
    <header class="space-head">
      <div><h1>${esc(space.name)}</h1><p class="muted">${esc(detail.type.displayName)} · ${th("space.youAre", { name: you.displayName, role: roleName(you.role) })}</p></div>
      <button type="button" class="secondary small" id="make-default">${th("space.makeDefault")}</button>
    </header>
    <div id="type-panel"></div>
    <section class="card"><h2>${th("space.activity")}</h2><ul id="activity" class="plain"></ul></section>
    <section class="card">
      <h2>${th("space.connect")}</h2>
      <p>${th("space.connectSpace")}</p><code class="copy">${esc(mcp.space)}</code>
      <p class="muted">${t("space.connectRoot", { url: `<code>${esc(mcp.root)}</code>` })}</p>
    </section>
    <section class="card">
      <h2>${th("space.members")}</h2>
      <ul class="plain">${members
        .map(
          (m) => `<li data-user="${esc(m.userId)}"><strong>${esc(m.displayName)}</strong> <span class="muted">${esc(m.email)}</span>
          ${
            isAdmin && m.userId !== you.userId && m.role !== "owner" && (you.role === "owner" || !atLeast(m.role, "admin"))
              ? `<select data-role>${["viewer", "member", ...(you.role === "owner" ? ["admin"] : [])].map((r) => `<option value="${r}" ${r === m.role ? "selected" : ""}>${esc(roleName(r))}</option>`).join("")}</select>
                 <button type="button" class="secondary small" data-remove>${th("space.remove")}</button>`
              : `<span class="pill">${esc(roleName(m.role))}</span>`
          }</li>`,
        )
        .join("")}</ul>
      ${
        isAdmin
          ? `<form id="invite" class="row wrap">
              <select name="role">${["member", "viewer", "admin"].map((r) => `<option value="${r}">${esc(roleName(r))}</option>`).join("")}</select>
              <input name="displayName" placeholder="${th("space.inviteName")}" maxlength="40" />
              <input name="email" type="email" placeholder="${th("space.inviteEmail")}" />
              <button type="submit">${th("space.inviteCreate")}</button>
              <p class="status" role="status"></p>
            </form>
            ${invitations.length ? `<p class="muted">${th("space.pending", { list: invitations.map((i) => `${i.displayName ?? i.email ?? "—"} (${roleName(i.role)})`).join(", ") })}</p>` : ""}
            <form id="space-locale" class="row wrap">
              <label>${th("space.language")}
                <select name="locale">${Object.entries(LANGUAGE_NAMES).map(([value, name]) => `<option value="${value}" ${value === space.locale ? "selected" : ""}>${name}</option>`).join("")}</select>
              </label>
              <p class="status" role="status"></p>
            </form>`
          : ""
      }
      ${you.role !== "owner" ? `<button type="button" class="secondary small" id="leave">${th("space.leave")}</button>` : ""}
    </section>
    <section class="card">
      <h2>${th("space.myNotifications")}</h2>
      <form id="notify" class="row wrap">
        <label class="choice"><input type="checkbox" name="enabled" ${notifications.enabled ? "checked" : ""}/> ${th("space.notifyWhen")}</label>
        <label>${th("space.quietFrom")} <input type="time" name="quietStart" value="${hhmm(notifications.quietStart)}"/></label>
        <label>${th("space.quietTo")} <input type="time" name="quietEnd" value="${hhmm(notifications.quietEnd)}"/></label>
        <button type="submit" class="secondary">${th("space.save")}</button>
        <p class="status" role="status"></p>
      </form>
      <p class="muted">${t("space.deviceHint")}</p>
    </section>`;

  $("#make-default").addEventListener("click", async () => {
    await api(`/api/spaces/${spaceId}/default`, { method: "PUT", body: {} });
    $("#make-default").textContent = t("space.isDefault");
  });
  root.querySelectorAll("[data-user]").forEach((row) => {
    $("[data-role]", row)?.addEventListener("change", async (e) => {
      await api(`/api/spaces/${spaceId}/members/${row.dataset.user}`, { method: "PATCH", body: { role: e.target.value } }).catch((err) => alert(err.message));
    });
    $("[data-remove]", row)?.addEventListener("click", async () => {
      if (!confirm(t("space.removeConfirm"))) return;
      await api(`/api/spaces/${spaceId}/members/${row.dataset.user}`, { method: "DELETE", body: {} });
      renderSpace();
    });
  });
  $("#invite")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = new FormData(form);
    try {
      const invite = await api(`/api/spaces/${spaceId}/invitations`, {
        method: "POST",
        body: { role: data.get("role"), displayName: data.get("displayName") || undefined, email: data.get("email") || undefined },
      });
      status(form, t("space.inviteLink", { url: invite.url }));
    } catch (error) {
      status(form, error.message, true);
    }
  });
  $("#space-locale")?.addEventListener("change", async (e) => {
    const form = e.currentTarget;
    try {
      await api(`/api/spaces/${spaceId}`, { method: "PATCH", body: { locale: new FormData(form).get("locale") } });
      status(form, t("common.saved"));
    } catch (error) {
      status(form, error.message, true);
    }
  });
  $("#leave")?.addEventListener("click", async () => {
    if (!confirm(t("space.leaveConfirm"))) return;
    await api(`/api/spaces/${spaceId}/members/${you.userId}`, { method: "DELETE", body: {} });
    location.href = "/spaces";
  });
  $("#notify").addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    try {
      await api(`/api/spaces/${spaceId}/notifications`, {
        method: "PUT",
        body: { enabled: data.get("enabled") === "on", quietStart: minutes(data.get("quietStart")), quietEnd: minutes(data.get("quietEnd")) },
      });
      status(e.target, t("common.saved"));
    } catch (error) {
      status(e.target, error.message, true);
    }
  });

  if (space.type === "feeding") renderFeeding(spaceId, you, space);
  const refresh = () => {
    loadActivity(spaceId);
    if (space.type === "feeding") loadFeeding(spaceId);
  };
  refresh();
  // Sync through the space: re-read periodically and whenever the tab regains focus.
  setInterval(refresh, 30_000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && refresh());
}

async function loadActivity(spaceId) {
  const { items } = await api(`/api/spaces/${spaceId}/activity`);
  $("#activity").innerHTML = items.length
    ? items
        .slice()
        .reverse()
        .map((a) => `<li>${esc(a.summary)} <span class="muted">· ${esc(dateTime(a.at))} · ${th("space.via", { via: a.via })}</span></li>`)
        .join("")
    : `<li class="muted">${th("space.noActivity")}</li>`;
}

// Feeding space type ------------------------------------------------------------

const f = (key, vars) => typeT("feeding", key, vars);
const fh = (key, vars) => typeTh("feeding", key, vars);

function renderFeeding(spaceId, you, space) {
  const canWrite = atLeast(you.role, "member");
  const unit = space.settings.volumeUnit ?? "ml";
  const weightUnit = space.settings.weightUnit ?? "g";
  const quick = (toolName, input, label, cls = "secondary") =>
    `<button type="button" class="${cls}" data-log='${esc(JSON.stringify({ tool: toolName, input }))}'>${fh(label)}</button>`;
  $("#type-panel").innerHTML = `
    <section class="card" id="summary"><p class="muted">${th("common.loading")}</p></section>
    ${
      canWrite
        ? `<section class="card">
            <h2>${fh("quickLog")}</h2>
            <form id="bottle" class="row wrap">
              <select name="method"><option value="bottle_formula">${fh("formula")}</option><option value="bottle_breastmilk">${fh("breastMilk")}</option></select>
              <input name="amount" type="number" min="1" max="1000" placeholder="${fh("amountPlaceholder", { unit })}" required />
              <button type="submit">${fh("logBottle")}</button>
            </form>
            <form id="weight" class="row wrap">
              <input name="weight" type="number" min="0" step="any" placeholder="${fh("weightPlaceholder", { unit: weightUnit })}" required />
              <button type="submit" class="secondary">${fh("logWeight")}</button>
            </form>
            <div class="row wrap">
              ${quick("log_feed", { method: "breast_left" }, "nursedLeft", "")}
              ${quick("log_feed", { method: "breast_right" }, "nursedRight", "")}
              ${quick("log_diaper", { diaper: "wet" }, "wetDiaper")}
              ${quick("log_diaper", { diaper: "dirty" }, "dirtyDiaper")}
              ${quick("log_diaper", { diaper: "both" }, "bothDiaper")}
              ${quick("log_sleep", { action: "start" }, "fellAsleep")}
              ${quick("log_sleep", { action: "end" }, "wokeUp")}
              ${quick("undo_last", {}, "undoLast", "link")}
            </div>
            <p class="status" id="log-status" role="status"></p>
          </section>`
        : ""
    }
    <section class="card"><h2>${fh("recent")}</h2><ul id="events" class="plain"></ul></section>`;

  const after = async (promise) => {
    const out = $("#log-status");
    try {
      await promise;
      out.textContent = t("common.saved");
      out.classList.remove("error");
      loadFeeding(spaceId);
      loadActivity(spaceId);
    } catch (error) {
      out.textContent = error.message;
      out.classList.add("error");
    }
  };
  document.querySelectorAll("[data-log]").forEach((button) =>
    button.addEventListener("click", () => {
      const { tool: name, input } = JSON.parse(button.dataset.log);
      after(tool(spaceId, name, input));
    }),
  );
  $("#bottle")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    after(tool(spaceId, "log_feed", { method: data.get("method"), amount: Number(data.get("amount")) }));
    e.target.reset();
  });
  $("#weight")?.addEventListener("submit", (e) => {
    e.preventDefault();
    after(tool(spaceId, "log_weight", { weight: Number(new FormData(e.target).get("weight")) }));
    e.target.reset();
  });
  $("#events").addEventListener("click", (e) => {
    const id = e.target.closest("[data-delete]")?.dataset.delete;
    if (id && confirm(f("deleteConfirm"))) after(tool(spaceId, "delete_event", { eventId: id }));
  });
}

function feedingLabel(e) {
  const parts = [];
  if (e.kind === "feed") {
    parts.push(fh("feed"), fh(`method.${e.method}`));
    if (e.amount) parts.push(esc(e.amount));
    if (e.endedAt) parts.push(fh("until", { time: e.endedAt.slice(11) }));
  } else if (e.kind === "diaper") {
    parts.push(fh("diaper"), fh(`diaper.${e.diaper}`));
    if (e.wetAmount) parts.push(fh("wetAmount", { amount: f(`amount.${e.wetAmount}`) }));
    if (e.dirtyAmount) parts.push(fh("dirtyAmount", { amount: f(`amount.${e.dirtyAmount}`) }));
  } else if (e.kind === "weight") {
    parts.push(fh("weight"), esc(e.weight));
    if (e.length) parts.push(fh("length", { value: e.length }));
    if (e.headCircumference) parts.push(fh("head", { value: e.headCircumference }));
  } else if (e.kind === "jaundice") {
    parts.push(fh("jaundice"), esc(e.bilirubin), fh(`bilirubin.${e.bilirubinMethod ?? "transcutaneous"}`));
  } else {
    parts.push(fh("sleepEntry"), e.endedAt ? fh("until", { time: e.endedAt.slice(11) }) : fh("ongoing"));
  }
  return parts.join(" · ");
}

async function loadFeeding(spaceId) {
  const [{ result: s }, { result: list }] = await Promise.all([tool(spaceId, "summarize"), tool(spaceId, "list_events", { limit: 20 })]);
  const lastFeed = s.lastFeed ? fh("ago", { time: s.lastFeed.at, ago: s.lastFeed.ago }) : fh("none");
  const lastDiaper = s.lastDiaper ? fh("agoShort", { ago: s.lastDiaper.ago }) : fh("none");
  $("#summary").innerHTML = `
    <h2>${fh("today")}</h2>
    <div class="stats">
      <div><b>${s.feeds.count}</b><span>${fh("feeds", { total: s.feeds.total })}</span></div>
      <div><b>${s.diapers.count}</b><span>${fh("diapers", { wet: s.diapers.wet, dirty: s.diapers.dirty })}</span></div>
      <div><b>${esc(s.sleep.total)}</b><span>${fh("sleep")}${s.sleep.sleepingNow ? ` · ${fh("asleepSince", { time: s.sleep.sleepingNow.since.slice(11) })}` : ""}</span></div>
    </div>
    <p class="muted">${f("lastFeed", { value: lastFeed })} · ${f("lastDiaper", { value: lastDiaper })}</p>
    ${growthLine(s.growth)}
    ${jaundiceLine(s.jaundice)}`;
  $("#events").innerHTML = list.events.length
    ? list.events
        .map(
          (e) => `<li><b>${esc(e.occurredAt.slice(11))}</b> ${feedingLabel(e)} <span class="muted">· ${fh("recordedBy", { who: e.recordedBy, via: e.recordedVia })}</span>
          <button type="button" class="link small" data-delete="${esc(e.id)}">${fh("delete")}</button></li>`,
        )
        .join("")
    : `<li class="muted">${fh("empty")}</li>`;
}

function jaundiceLine(j) {
  if (!j?.latest) return "";
  const age = j.latest.ageHours !== null ? fh("ageHours", { hours: j.latest.ageHours }) : "";
  const change = j.change ? fh("trend", { change: j.change.change, trend: f(`trend.${j.change.trend}`) }) : "";
  return `<p class="muted">${fh("jaundiceLine", { value: j.latest.value, at: j.latest.at })}${age}${change}</p>`;
}

function growthLine(g) {
  if (!g?.latest) return g?.birthWeight ? `<p class="muted">${fh("birthWeight", { value: g.birthWeight })}</p>` : "";
  const since = g.sinceBirth ? fh("sinceBirth", { change: g.sinceBirth.change, percent: g.sinceBirth.percent }) : "";
  return `<p class="muted">${fh("weightLine", { value: g.latest.weight, date: g.latest.at.slice(0, 10) })}${since}</p>`;
}

if (document.body.dataset.page === "space") renderSpace();
