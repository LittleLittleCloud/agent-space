// Shared browser helpers: i18n, API calls, formatting, icons and the sheet / toast / confirm components.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// i18n: the server inlines the viewer's strings as JSON (see src/ui.tsx).
const I18N = (() => {
  try {
    return JSON.parse(document.getElementById("i18n")?.textContent ?? "{}");
  } catch {
    return {};
  }
})();
export const LOCALE = I18N.locale ?? document.documentElement.lang ?? "en";
const STRINGS = I18N.strings ?? {};
/** t("space.via", { via }) → the template for the viewer's locale with {via} filled in (values are not escaped). */
export function t(key, vars = {}) {
  const template = STRINGS[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}
/** Same, with every value HTML-escaped: for building innerHTML. */
export const th = (key, vars = {}) => t(key, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, esc(v)])));
export const roleName = (role) => t(`role.${role}`);

export async function api(path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data?.error?.message ?? data?.message ?? t("common.requestFailed", { status: res.status }));
    error.code = data?.error?.code ?? data?.code;
    error.status = res.status;
    throw error;
  }
  return data;
}

/** Calls a space type tool as the signed-in user (attributed to "Web"). */
export async function tool(spaceId, name, input = {}) {
  const { result } = await api(`/api/spaces/${spaceId}/tools/${name}`, { method: "POST", body: { input, clientRequestId: crypto.randomUUID() } });
  return result;
}

// Time -------------------------------------------------------------------------
// Entries carry local times in the space's time zone ("2026-11-24 14:20"). We compare them as if they
// were UTC, against "now" rendered in the same zone, which keeps every difference in wall-clock minutes.

/** "YYYY-MM-DD HH:MM" now in `timeZone`. */
export function spaceNow(timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
/** Local "YYYY-MM-DD HH:MM" (or ISO-ish) → wall-clock milliseconds. */
export const localMs = (value) => Date.parse(`${String(value).replace(" ", "T").slice(0, 16)}:00Z`);
/** Wall-clock milliseconds → "YYYY-MM-DDTHH:MM", the format the tools accept as space-local time. */
export const toLocalInput = (ms) => new Date(ms).toISOString().slice(0, 16);
export const clock = (value) => String(value).slice(11, 16);
export const dateOf = (value) => String(value).slice(0, 10);
export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** 95 → "1 h 35 min" / "1小时35分". */
export function duration(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return t("dur.m", { m });
  const h = Math.floor(m / 60);
  return m % 60 ? t("dur.hm", { h, m: m % 60 }) : t("dur.h", { h });
}
export const ago = (minutes) => (minutes < 1 ? t("time.justNow") : t("time.ago", { d: duration(minutes) }));

/** "Today", "Yesterday" or a short date, for grouping lists by day. */
export function dayLabel(day, today) {
  const diff = Math.round((localMs(`${today} 00:00`) - localMs(`${day} 00:00`)) / DAY);
  if (diff === 0) return t("day.today");
  if (diff === 1) return t("day.yesterday");
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", month: "short", day: "numeric", weekday: "short" });
}
export const shortDate = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", month: "numeric", day: "numeric" });

// Icons ------------------------------------------------------------------------
const PATHS = {
  bottle: '<path d="M9 3h6M10 3v3L8 9v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V9l-2-3V3M8 13h8"/>',
  diaper: '<path d="M3 7h18v3a9 9 0 0 1-18 0V7z"/><path d="M8 7v3M16 7v3"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  scale: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 10a3 3 0 0 1 6 0M12 10l1.5-1.5"/>',
  ruler: '<rect x="8" y="3" width="8" height="18" rx="2"/><path d="M8 7h3M8 11h4M8 15h3"/>',
  head: '<circle cx="12" cy="13" r="8"/><path d="M4.5 10.5c4.5 2 10.5 2 15 0M9.5 16.5c1.5 1.3 3.5 1.3 5 0"/>',
  tree: '<path d="M12 3l6 8h-3l4 6H5l4-6H6z"/><path d="M12 17v4"/>',
  bath: '<path d="M3 12h18v1a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6v-1z"/><path d="M6 12V6a2 2 0 0 1 4 0M7 19l-1 2M17 19l1 2"/>',
  drop: '<path d="M12 3c3 4 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-7 6-11z"/>',
  spoon: '<path d="M12 13v8M9 7a3 4 0 1 0 6 0 3 4 0 1 0-6 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  app: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
  chat: '<path d="M4 5h16v11H8l-4 4z"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
};
export const icon = (name, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] ?? ""}</svg>`;

/** Stable colour class for someone's avatar. */
export function avatarClass(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return `c${(h % 5) + 1}`;
}
export const initial = (name) => [...(String(name ?? "").trim() || "?")][0].toUpperCase();

// Toast --------------------------------------------------------------------------

/** Short message at the bottom; `action` adds a button (e.g. Undo). */
export function toast(message, { action, onAction, error = false, timeout = 6000 } = {}) {
  const host = document.getElementById("toasts");
  if (!host) return;
  host.replaceChildren();
  const el = document.createElement("div");
  el.className = `toast${error ? " error" : ""}`;
  el.setAttribute("role", error ? "alert" : "status");
  el.innerHTML = `${error ? "" : `<span style="color:var(--toast-accent)">${icon("check", 20)}</span>`}<span class="grow"></span>`;
  el.querySelector(".grow").textContent = message;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-action";
    button.textContent = action;
    button.addEventListener("click", () => {
      el.remove();
      onAction?.();
    });
    el.append(button);
  }
  host.append(el);
  setTimeout(() => el.remove(), timeout);
}
export const toastError = (error) => toast(error?.message ?? String(error), { error: true });

// Sheet ---------------------------------------------------------------------------

/**
 * Bottom sheet on phones, centered dialog on wider screens. `body` is HTML; the sheet's <form>
 * calls onSubmit(form, dialog) and closes when it resolves. Returns the <dialog>.
 */
export function openSheet({ title, body, submitLabel, onSubmit, onMount }) {
  const dialog = document.createElement("dialog");
  dialog.className = "sheet";
  dialog.innerHTML = `<form class="sheet-body" method="dialog">
    <div class="sheet-handle" aria-hidden="true"></div>
    <div class="sheet-head"><h2>${esc(title)}</h2>
      <button type="button" class="icon-btn" data-close aria-label="${th("common.close")}">${icon("close", 18)}</button></div>
    ${body}
    ${submitLabel ? `<button type="submit" class="btn lg block" data-submit>${esc(submitLabel)}</button>` : ""}
    <p class="status" role="status"></p>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const close = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  dialog.querySelector("[data-close]").addEventListener("click", close);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    const submit = form.querySelector("[data-submit]");
    if (submit) submit.disabled = true;
    try {
      await onSubmit(form, dialog);
      close();
    } catch (error) {
      const status = form.querySelector(".status");
      status.textContent = error.message;
      status.classList.add("error");
    } finally {
      if (submit) submit.disabled = false;
    }
  });
  onMount?.(dialog, form);
  dialog.showModal();
  return dialog;
}

/** Confirmation dialog; resolves true when confirmed. */
export function confirmDialog({ title, body = "", confirmLabel, danger = false }) {
  return new Promise((resolve) => {
    let confirmed = false;
    const dialog = openSheet({
      title,
      body: `${body ? `<p style="color:var(--ink-2)">${esc(body)}</p>` : ""}
        <div class="form-actions" style="justify-content:flex-end">
          <button type="button" class="btn secondary" data-close-cancel>${th("common.cancel")}</button>
          <button type="submit" class="btn ${danger ? "danger-solid" : ""}">${esc(confirmLabel)}</button>
        </div>`,
      onSubmit: async () => {
        confirmed = true;
      },
      onMount: (d) => d.querySelector("[data-close-cancel]").addEventListener("click", () => d.close()),
    });
    dialog.addEventListener("close", () => resolve(confirmed));
  });
}

/** Wires a segmented control / choice group: buttons with data-value inside `root`; returns a getter. */
export function choiceGroup(root, { attr = "aria-pressed", onChange } = {}) {
  const buttons = $$("[data-value]", root);
  const select = (button) => {
    for (const b of buttons) b.setAttribute(attr, String(b === button));
    onChange?.(button.dataset.value);
  };
  for (const b of buttons) b.addEventListener("click", () => select(b));
  return () => buttons.find((b) => b.getAttribute(attr) === "true")?.dataset.value ?? null;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("common.copied"), { timeout: 2500 });
  } catch {
    window.prompt(t("common.copyPrompt"), text);
  }
}
