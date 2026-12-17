// Agent Space web app: progressive enhancement over server-rendered pages.
import { $, $$, api, copyText, esc, t, th, toast, toastError } from "./lib.js";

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

// Sign-in codes: the code is typed in the window that asked for it, which may
// be an agent app's embedded browser that the email link could never reach.
const CODE_ERRORS = {
  INVALID_OTP: "login.invalidCode",
  OTP_EXPIRED: "login.expiredCode",
  TOO_MANY_ATTEMPTS: "login.tooManyAttempts",
};
function signInError(error) {
  if (error.status === 429) return new Error(t("login.rateLimited"));
  return CODE_ERRORS[error.code] ? new Error(t(CODE_ERRORS[error.code])) : error;
}

async function sendCode(email, next) {
  await api("/api/auth/email-otp/send-verification-otp", {
    method: "POST",
    body: { email, type: "sign-in" },
    // Carried into the email's link, so it continues where this page would have.
    headers: { "x-sign-in-next": next },
  }).catch((error) => {
    throw signInError(error);
  });
}

async function signInWithCode(email, code, next, form) {
  await api("/api/auth/sign-in/email-otp", { method: "POST", body: { email, otp: code } }).catch((error) => {
    throw signInError(error);
  });
  status(form, t("login.signedIn"));
  location.href = next;
}

const enterCode = $('[data-form="enter-code"]');

onSubmit('[data-form="send-code"]', async (form, data) => {
  const email = String(data.get("email")).trim();
  const button = $("button[type=submit]", form);
  button.disabled = true;
  try {
    await sendCode(email, form.dataset.next);
  } finally {
    button.disabled = false;
  }
  status(form, "");
  form.hidden = true;
  enterCode.dataset.email = email;
  enterCode.hidden = false;
  status(enterCode, t("login.codeSent", { email }));
  $("input[name=code]", enterCode).focus();
});

onSubmit('[data-form="enter-code"]', async (form, data) => {
  const code = String(data.get("code")).replace(/\D/g, "");
  await signInWithCode(form.dataset.email, code, form.dataset.next, form);
});

document.addEventListener("click", async (event) => {
  const action = event.target.closest?.("[data-action]")?.dataset.action;
  if (!enterCode || (action !== "resend-code" && action !== "change-email")) return;
  if (action === "change-email") {
    enterCode.hidden = true;
    $('[data-form="send-code"]').hidden = false;
    $('[data-form="send-code"] input[name=email]').focus();
    return;
  }
  try {
    await sendCode(enterCode.dataset.email, enterCode.dataset.next);
    status(enterCode, t("login.codeSent", { email: enterCode.dataset.email }));
  } catch (error) {
    status(enterCode, error.message, true);
  }
});

// The email's link: a button, never an automatic sign-in (see /login/code).
onSubmit('[data-form="confirm-code"]', async (form) => {
  await signInWithCode(form.dataset.email, form.dataset.code, form.dataset.next, form);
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

// Preselect the browser's zone. Runtimes name some zones differently ("Asia/Calcutta" vs "Asia/Kolkata"),
// so fall back to the option this browser resolves to the same zone.
$$("[data-default-timezone]").forEach((select) => {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const resolve = (tz) => {
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
    } catch {
      return null;
    }
  };
  const options = [...select.options];
  const match = options.find((o) => o.value === local) ?? options.find((o) => resolve(o.value) === resolve(local));
  if (match) select.value = match.value;
});

// Type-specific fields only show for their type.
const createForm = $('[data-form="create-space"]');
if (createForm) {
  const sync = () => {
    const type = new FormData(createForm).get("type");
    $$("[data-type-field]", createForm).forEach((el) => (el.hidden = el.dataset.typeField !== type));
  };
  // The collapsed "More" row shows the current time zone and language.
  const summarize = () => {
    for (const name of ["timezone", "locale"]) {
      const select = createForm.elements[name];
      const out = $(`[data-summary="${name}"]`, createForm);
      if (select && out) out.textContent = select.selectedOptions[0]?.textContent ?? "";
    }
  };
  createForm.addEventListener("change", () => (sync(), summarize()));
  sync();
  summarize();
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

// Agents and account settings --------------------------------------------------------

async function loadConnections() {
  const list = $("#connections");
  if (!list) return;
  const { connections } = await api("/api/connections");
  list.innerHTML = connections.length
    ? connections
        .map((c) => {
          const scope = c.spaceName ? th("connections.onlySpace", { space: c.spaceName }) : th("connections.allSpaces");
          const used = th("connections.lastUsed", { when: c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : t("connections.never") });
          return `<div class="list-row divided"><span class="text"><span class="title">${esc(c.clientName)}</span><span class="meta">${used}</span></span>
          <span class="pill">${scope}</span>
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

if (page === "agents") {
  loadConnections();
  const select = $("#agent-space");
  select?.addEventListener("change", () => {
    const url = select.dataset.mcpBase + select.value;
    $("#agent-space-url").textContent = url;
    $("#agent-space-copy").dataset.copy = url;
  });
}

// Signing in to a service leaves this page and comes back to /settings?connected=… (or connect_error=…).
async function signIn(body) {
  try {
    const { url } = await api("/api/service-connections/oauth/start", { method: "POST", body });
    location.assign(url);
  } catch (error) {
    toastError(error);
  }
}

async function loadConnectors() {
  const box = $("#service-connectors");
  if (!box) return;
  const { connectors } = await api("/api/service-connections/connectors");
  box.innerHTML = connectors
    .map((c) => `<button type="button" class="btn secondary" data-connect="${esc(c.id)}">${th("services.connect", { name: c.name })}</button>`)
    .join("");
  $$("[data-connect]", box).forEach((button) =>
    button.addEventListener("click", () => {
      const name = prompt(t("services.namePrompt"), `${button.dataset.connect}-main`);
      if (name) signIn({ connector: button.dataset.connect, name: name.trim() });
    }),
  );
}

// Outside services: the user's own accounts. Keys go in and never come back.
async function loadServices() {
  const list = $("#service-connections");
  if (!list) return;
  const { connections } = await api("/api/service-connections");
  list.innerHTML = connections.length
    ? connections
        .map((c) => {
          const meta = [c.hosts.join(", "), c.account].filter(Boolean).map(esc).join(" · ");
          return `<div class="list-row divided"><span class="text"><span class="title"><code>${esc(c.name)}</code></span><span class="meta">${meta}</span></span>
          ${c.status === "ok" ? "" : `<span class="pill">${th("services.reconnect")}</span>`}
          ${c.auth === "api_key" ? `<button type="button" class="btn sm secondary" data-replace="${esc(c.id)}" data-name="${esc(c.name)}">${th("services.replace")}</button>` : `<button type="button" class="btn sm secondary" data-reconnect="${esc(c.id)}">${th("services.signInAgain")}</button>`}
          <button type="button" class="btn sm ghost" data-drop="${esc(c.id)}" data-name="${esc(c.name)}">${th("services.remove")}</button></div>`;
        })
        .join("")
    : `<div class="list-empty">${th("services.empty")}</div>`;
  $$("[data-drop]", list).forEach((button) =>
    button.addEventListener("click", async () => {
      if (!confirm(t("services.removeConfirm", { name: button.dataset.name }))) return;
      await api(`/api/service-connections/${button.dataset.drop}`, { method: "DELETE", body: {} }).catch(toastError);
      loadServices();
    }),
  );
  $$("[data-reconnect]", list).forEach((button) =>
    button.addEventListener("click", () => signIn({ connector: "", connectionId: button.dataset.reconnect })),
  );
  $$("[data-replace]", list).forEach((button) =>
    button.addEventListener("click", async () => {
      const secret = prompt(t("services.replacePrompt", { name: button.dataset.name }));
      if (!secret) return;
      await api(`/api/service-connections/${button.dataset.replace}/secret`, { method: "PUT", body: { secret } }).catch(toastError);
      loadServices();
    }),
  );
}

if (page === "settings") {
  $('[data-action="enable-push"]')?.addEventListener("click", enablePush);
  $('[data-action="disable-push"]')?.addEventListener("click", disablePush);
  loadServices().catch(toastError);
  loadConnectors().catch(toastError);
  const back = new URLSearchParams(location.search);
  if (back.has("connected")) toast(t("services.connected", { name: back.get("connected") }));
  if (back.has("connect_error")) toast(back.get("connect_error"), { error: true, timeout: 15000 });
  if (back.has("connected") || back.has("connect_error")) history.replaceState(null, "", `/settings${location.hash}`);
  onSubmit('[data-form="add-service"]', async (form, data) => {
    const hosts = String(data.get("hosts")).split(",").map((h) => h.trim()).filter(Boolean);
    const account = String(data.get("account") ?? "").trim();
    await api("/api/service-connections", {
      method: "POST",
      body: { name: String(data.get("name")).trim(), hosts, secret: String(data.get("secret")), ...(account ? { account } : {}) },
    });
    form.reset();
    status(form, t("services.added"));
    loadServices();
  });
}

if (page === "space") import("./space.js").then((m) => m.start());
