// Agent Space web app: progressive enhancement over server-rendered pages.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? data?.message ?? `Request failed (${res.status})`);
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
  status(form, "Check your email for the sign-in link.");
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
  if (navigator.language && !navigator.language.startsWith("zh")) settings.locale = "en";
  const { id } = await api("/api/spaces", {
    method: "POST",
    body: { type: data.get("type"), name: data.get("name"), displayName: data.get("displayName"), timezone: data.get("timezone"), settings },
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
        .map(
          (c) => `<li><strong>${esc(c.clientName)}</strong> <span class="muted">${c.spaceName ? `only “${esc(c.spaceName)}”` : "all spaces"} · last used ${c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : "never"}</span>
          <button type="button" class="secondary small" data-revoke="${esc(c.id)}">Revoke</button></li>`,
        )
        .join("")
    : `<li class="muted">No agents connected yet.</li>`;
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
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      throw new Error("This browser cannot receive push notifications here. On iPhone, open Agent Space from the home screen.");
    }
    const { publicKey } = await api("/api/push/key");
    if (!publicKey) throw new Error("Push is not configured on this server yet.");
    if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications were not allowed.");
    const registration = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
    await api("/api/push/subscriptions", { method: "POST", body: subscription.toJSON() });
    out.textContent = "Notifications are on for this device.";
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
  out.textContent = "Notifications are off for this device.";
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
    root.innerHTML = `<section class="card narrow"><h1>Space unavailable</h1><p>${esc(error.message)}</p></section>`;
    return;
  }
  const { space, you, members, invitations, notifications, mcp } = detail;
  const isAdmin = atLeast(you.role, "admin");
  root.innerHTML = `
    <header class="space-head">
      <div><h1>${esc(space.name)}</h1><p class="muted">${esc(detail.type.displayName)} · you are ${esc(you.displayName)} (${esc(you.role)})</p></div>
      <button type="button" class="secondary small" id="make-default">Make my default</button>
    </header>
    <div id="type-panel"></div>
    <section class="card"><h2>Activity</h2><ul id="activity" class="plain"></ul></section>
    <section class="card">
      <h2>Connect your agent</h2>
      <p>This URL gives an agent access to this space only:</p><code class="copy">${esc(mcp.space)}</code>
      <p class="muted">Or use <code>${esc(mcp.root)}</code> for all your spaces.</p>
    </section>
    <section class="card">
      <h2>Members</h2>
      <ul class="plain">${members
        .map(
          (m) => `<li data-user="${esc(m.userId)}"><strong>${esc(m.displayName)}</strong> <span class="muted">${esc(m.email)}</span>
          ${
            isAdmin && m.userId !== you.userId && m.role !== "owner" && (you.role === "owner" || !atLeast(m.role, "admin"))
              ? `<select data-role>${["viewer", "member", ...(you.role === "owner" ? ["admin"] : [])].map((r) => `<option ${r === m.role ? "selected" : ""}>${r}</option>`).join("")}</select>
                 <button type="button" class="secondary small" data-remove>Remove</button>`
              : `<span class="pill">${esc(m.role)}</span>`
          }</li>`,
        )
        .join("")}</ul>
      ${
        isAdmin
          ? `<form id="invite" class="row wrap">
              <select name="role"><option value="member">member</option><option value="viewer">viewer</option>${you.role === "owner" || you.role === "admin" ? `<option value="admin">admin</option>` : ""}</select>
              <input name="displayName" placeholder="Name in this space (e.g. 奶奶)" maxlength="40" />
              <input name="email" type="email" placeholder="Email (optional)" />
              <button type="submit">Create invite link</button>
              <p class="status" role="status"></p>
            </form>
            ${invitations.length ? `<p class="muted">Pending: ${invitations.map((i) => `${esc(i.displayName ?? i.email ?? "invite")} (${esc(i.role)})`).join(", ")}</p>` : ""}`
          : ""
      }
      ${you.role !== "owner" ? `<button type="button" class="secondary small" id="leave">Leave space</button>` : ""}
    </section>
    <section class="card">
      <h2>My notifications for this space</h2>
      <form id="notify" class="row wrap">
        <label class="choice"><input type="checkbox" name="enabled" ${notifications.enabled ? "checked" : ""}/> Notify me when others log</label>
        <label>Quiet from <input type="time" name="quietStart" value="${hhmm(notifications.quietStart)}"/></label>
        <label>to <input type="time" name="quietEnd" value="${hhmm(notifications.quietEnd)}"/></label>
        <button type="submit" class="secondary">Save</button>
        <p class="status" role="status"></p>
      </form>
      <p class="muted">Turn on notifications for this device in <a href="/settings">Settings</a>.</p>
    </section>`;

  $("#make-default").addEventListener("click", async () => {
    await api(`/api/spaces/${spaceId}/default`, { method: "PUT", body: {} });
    $("#make-default").textContent = "Default ✓";
  });
  root.querySelectorAll("[data-user]").forEach((row) => {
    $("[data-role]", row)?.addEventListener("change", async (e) => {
      await api(`/api/spaces/${spaceId}/members/${row.dataset.user}`, { method: "PATCH", body: { role: e.target.value } }).catch((err) => alert(err.message));
    });
    $("[data-remove]", row)?.addEventListener("click", async () => {
      if (!confirm("Remove this member? Their agents lose access immediately.")) return;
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
      status(form, `Share this link (valid 7 days): ${invite.url}`);
    } catch (error) {
      status(form, error.message, true);
    }
  });
  $("#leave")?.addEventListener("click", async () => {
    if (!confirm("Leave this space?")) return;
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
      status(e.target, "Saved.");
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
        .map((a) => `<li>${esc(a.summary)} <span class="muted">· ${new Date(a.at).toLocaleString()} · via ${esc(a.via)}</span></li>`)
        .join("")
    : `<li class="muted">Nothing yet.</li>`;
}

function renderFeeding(spaceId, you, space) {
  const canWrite = atLeast(you.role, "member");
  const unit = space.settings.volumeUnit ?? "ml";
  const weightUnit = space.settings.weightUnit ?? "g";
  $("#type-panel").innerHTML = `
    <section class="card" id="summary"><p class="muted">Loading…</p></section>
    ${
      canWrite
        ? `<section class="card">
            <h2>Quick log</h2>
            <form id="bottle" class="row wrap">
              <select name="method"><option value="bottle_formula">Formula</option><option value="bottle_breastmilk">Breast milk</option></select>
              <input name="amount" type="number" min="1" max="1000" placeholder="Amount (${esc(unit)})" required />
              <button type="submit">Log bottle</button>
            </form>
            <form id="weight" class="row wrap">
              <input name="weight" type="number" min="0" step="any" placeholder="Weight (${esc(weightUnit)})" required />
              <button type="submit" class="secondary">Log weight</button>
            </form>
            <div class="row wrap">
              <button type="button" data-log='{"tool":"log_feed","input":{"method":"breast_left"}}'>Nursed (left)</button>
              <button type="button" data-log='{"tool":"log_feed","input":{"method":"breast_right"}}'>Nursed (right)</button>
              <button type="button" class="secondary" data-log='{"tool":"log_diaper","input":{"diaper":"wet"}}'>Wet diaper</button>
              <button type="button" class="secondary" data-log='{"tool":"log_diaper","input":{"diaper":"dirty"}}'>Dirty diaper</button>
              <button type="button" class="secondary" data-log='{"tool":"log_diaper","input":{"diaper":"both"}}'>Both</button>
              <button type="button" class="secondary" data-log='{"tool":"log_sleep","input":{"action":"start"}}'>Fell asleep</button>
              <button type="button" class="secondary" data-log='{"tool":"log_sleep","input":{"action":"end"}}'>Woke up</button>
              <button type="button" class="link" data-log='{"tool":"undo_last","input":{}}'>Undo my last</button>
            </div>
            <p class="status" id="log-status" role="status"></p>
          </section>`
        : ""
    }
    <section class="card"><h2>Recent entries</h2><ul id="events" class="plain"></ul></section>`;

  const after = async (promise) => {
    const out = $("#log-status");
    try {
      await promise;
      out.textContent = "Saved.";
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
    if (id && confirm("Delete this entry?")) after(tool(spaceId, "delete_event", { eventId: id }));
  });
}

async function loadFeeding(spaceId) {
  const [{ result: s }, { result: list }] = await Promise.all([tool(spaceId, "summarize"), tool(spaceId, "list_events", { limit: 20 })]);
  $("#summary").innerHTML = `
    <h2>Today</h2>
    <div class="stats">
      <div><b>${s.feeds.count}</b><span>feeds · ${esc(s.feeds.total)}</span></div>
      <div><b>${s.diapers.count}</b><span>diapers · ${s.diapers.wet} wet / ${s.diapers.dirty} dirty</span></div>
      <div><b>${esc(s.sleep.total)}</b><span>sleep${s.sleep.sleepingNow ? ` · asleep since ${esc(s.sleep.sleepingNow.since.slice(11))}` : ""}</span></div>
    </div>
    <p class="muted">Last feed: ${s.lastFeed ? `${esc(s.lastFeed.at)} (${esc(s.lastFeed.ago)} ago)` : "—"} · Last diaper: ${s.lastDiaper ? `${esc(s.lastDiaper.ago)} ago` : "—"}</p>
    ${growthLine(s.growth)}
    ${jaundiceLine(s.jaundice)}`;
  const label = (e) =>
    e.kind === "feed"
      ? `Feed · ${esc(e.method?.replace(/_/g, " "))}${e.amount ? ` · ${esc(e.amount)}` : ""}${e.endedAt ? ` · until ${esc(e.endedAt.slice(11))}` : ""}`
      : e.kind === "diaper"
        ? `Diaper · ${esc(e.diaper)}${e.wetAmount ? ` · wet ${esc(e.wetAmount)}` : ""}${e.dirtyAmount ? ` · dirty ${esc(e.dirtyAmount)}` : ""}`
        : e.kind === "weight"
          ? `Weight · ${esc(e.weight)}${e.length ? ` · length ${esc(e.length)}` : ""}${e.headCircumference ? ` · head ${esc(e.headCircumference)}` : ""}`
          : e.kind === "jaundice"
            ? `Jaundice · ${esc(e.bilirubin)} · ${e.bilirubinMethod === "serum" ? "blood test" : "skin meter"}`
            : `Sleep${e.endedAt ? ` · until ${esc(e.endedAt.slice(11))}` : " · ongoing"}`;
  $("#events").innerHTML = list.events.length
    ? list.events
        .map(
          (e) => `<li><b>${esc(e.occurredAt.slice(11))}</b> ${label(e)} <span class="muted">· ${esc(e.recordedBy)} via ${esc(e.recordedVia)}</span>
          <button type="button" class="link small" data-delete="${esc(e.id)}">delete</button></li>`,
        )
        .join("")
    : `<li class="muted">No entries yet. Log one above, or ask your agent.</li>`;
}

function jaundiceLine(j) {
  if (!j?.latest) return "";
  const age = j.latest.ageHours !== null ? ` (${j.latest.ageHours} h old)` : "";
  const change = j.change ? ` · ${esc(j.change.change)}, ${esc(j.change.trend)}` : "";
  return `<p class="muted">Jaundice: ${esc(j.latest.value)} on ${esc(j.latest.at)}${age}${change}</p>`;
}

function growthLine(g) {
  if (!g?.latest) return g?.birthWeight ? `<p class="muted">Birth weight: ${esc(g.birthWeight)}</p>` : "";
  const since = g.sinceBirth ? ` · ${esc(g.sinceBirth.change)} (${g.sinceBirth.percent}%) since birth` : "";
  return `<p class="muted">Weight: ${esc(g.latest.weight)} on ${esc(g.latest.at.slice(0, 10))}${since}</p>`;
}

if (document.body.dataset.page === "space") renderSpace();
