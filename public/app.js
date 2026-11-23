// Agent Space web app: progressive enhancement over server-rendered pages.
import { $, $$, api, copyText, esc, t, th, toastError } from "./lib.js";

const page = document.body.dataset.page;

function status(form, message, isError = false) {
  const el = $(".status", form);
  if (el) {
    el.textContent = message;
    el.classList.toggle("error", isError);
  }
}

function onSubmit(selector, handler) {
  $$(selector).forEach((form) =>
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submitter = event.submitter;
      if (submitter) submitter.disabled = true;
      try {
        await handler(form, new FormData(form), submitter);
      } catch (error) {
        status(form, error.message, true);
      } finally {
        if (submitter) submitter.disabled = false;
      }
    }),
  );
}

// Language switch: come back to this page after the cookie is set.
$$("a[href^='/locale/']").forEach((link) => {
  link.href = `${link.getAttribute("href")}?next=${encodeURIComponent(location.pathname + location.search)}`;
});

// Menus are <details>: close them on outside click and Escape.
document.addEventListener("click", (event) => {
  for (const menu of $$("details.menu[open]")) if (!menu.contains(event.target)) menu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") for (const menu of $$("details.menu[open]")) menu.open = false;
});

document.addEventListener("click", async (event) => {
  const target = event.target.closest?.("[data-action], [data-copy]");
  if (!target) return;
  if (target.dataset.copy) {
    event.preventDefault();
    copyText(target.dataset.copy);
  } else if (target.dataset.action === "sign-out") {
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

$$("[data-default-timezone]").forEach((input) => {
  input.value ||= Intl.DateTimeFormat().resolvedOptions().timeZone;
});

// Type-specific fields only show for their type.
const createForm = $('[data-form="create-space"]');
if (createForm) {
  const sync = () => {
    const type = new FormData(createForm).get("type");
    $$("[data-type-field]", createForm).forEach((el) => (el.hidden = el.dataset.typeField !== type));
  };
  createForm.addEventListener("change", sync);
  sync();
}

onSubmit('[data-form="create-space"]', async (form, data) => {
  const settings = {};
  if (data.get("type") === "feeding") {
    settings.volumeUnit = data.get("volumeUnit");
    if (data.get("babyName")) settings.babyName = data.get("babyName");
  }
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

/** Space cards ask their type for a couple of live facts ("last feed 2 h ago"). */
async function loadSpaceCards() {
  for (const card of $$("[data-space-card]")) {
    try {
      const module = await import(`./types/${card.dataset.type}.js`);
      const facts = await module.cardFacts?.(card.dataset.spaceCard, card.dataset.timezone);
      if (!facts?.length) continue;
      $("[data-facts]", card).innerHTML = facts
        .map((f) => `<div class="fact ${esc(f.tone ?? "")}"><span class="label">${esc(f.label)}</span><span class="value">${esc(f.value)}</span></div>`)
        .join("");
    } catch {
      // A card without facts still links to its space.
    }
  }
}
if (page === "spaces") loadSpaceCards();

// Account settings ------------------------------------------------------------------

async function loadConnections() {
  const list = $("#connections");
  if (!list) return;
  const { connections } = await api("/api/connections");
  list.innerHTML = connections.length
    ? connections
        .map((c) => {
          const scope = c.spaceName ? th("connections.onlySpace", { space: c.spaceName }) : th("connections.allSpaces");
          const used = th("connections.lastUsed", { when: c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : t("connections.never") });
          return `<div class="list-row divided"><span class="text"><span class="title">${esc(c.clientName)}</span><span class="meta">${scope} · ${used}</span></span>
          <button type="button" class="btn sm secondary" data-revoke="${esc(c.id)}">${th("connections.revoke")}</button></div>`;
        })
        .join("")
    : `<div class="list-empty">${th("connections.empty")}</div>`;
  $$("[data-revoke]", list).forEach((button) =>
    button.addEventListener("click", async () => {
      await api(`/api/connections/${button.dataset.revoke}`, { method: "DELETE", body: {} }).catch(toastError);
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

if (page === "settings") {
  loadConnections();
  $('[data-action="enable-push"]')?.addEventListener("click", enablePush);
  $('[data-action="disable-push"]')?.addEventListener("click", disablePush);
}

if (page === "space") import("./space.js").then((m) => m.start());
