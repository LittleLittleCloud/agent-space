// Ledger space type: home (this month, top categories, recent), transactions, accounts and the
// "record one" sheet. Loaded by public/space.js; strings come from src/spaces/ledger/ui-messages.ts.
// Every write goes through the same tools agents use.
import { toImportRows as mapRows } from "./ledger-csv.js";
import { $, $$, LOCALE, choiceGroup, confirmDialog, dayLabel, esc, icon, openSheet, spaceNow, t, th, toast, toastError, tool } from "../lib.js";

const L = (key, vars) => t(`types.ledger.${key}`, vars);
const Lh = (key, vars) => th(`types.ledger.${key}`, vars);
const RANK = { viewer: 0, member: 1, admin: 2, owner: 3 };
const atLeast = (role, min) => RANK[role] >= RANK[min];
const SYMBOLS = { CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "JP¥", HKD: "HK$", TWD: "NT$", SGD: "S$", AUD: "A$", CAD: "C$" };
const HOLDERS = ["asset", "liability"];

function ensureStyles() {
  if ($("link[data-ledger-css]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/types/ledger.css";
  link.dataset.ledgerCss = "";
  document.head.append(link);
}

export function setup(ctx) {
  ensureStyles();
  const base = ctx.space.settings?.baseCurrency ?? "CNY";
  ctx.setSubtitle(L("subtitle", { n: ctx.detail.members?.length ?? 1, currency: base }));
}

// Money -----------------------------------------------------------------------------

/** "-1234.5" → "−¥1,234.50" (people); decimals kept as the server sent them. */
export function money(value, currency, { sign = false } = {}) {
  const text = String(value ?? "0");
  const negative = text.startsWith("-");
  const [whole, fraction] = text.replace(/^[-+]/, "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const number = fraction === undefined ? grouped : `${grouped}.${fraction}`;
  const symbol = SYMBOLS[currency];
  const body = symbol ? `${symbol}${number}` : `${number} ${currency}`;
  return `${negative ? "−" : sign ? "+" : ""}${body}`;
}
const num = (value) => Number.parseFloat(String(value ?? "0"));
/** Whole units for headline numbers: "¥13,157". */
const round = (value, currency) => money(String(Math.round(num(value))), currency);
const monthOf = (day) => day.slice(0, 7);
const firstOf = (day) => `${monthOf(day)}-01`;
function shiftMonth(day, months) {
  const [y, m, d] = day.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.toISOString().slice(0, 7)}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
const monthLabel = (day) => new Date(`${firstOf(day)}T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", year: "numeric", month: "long" });

// Shared pieces ------------------------------------------------------------------------

const KIND_TONE = { expense: "out", income: "in", transfer: "move", journal: "move", opening: "move" };

/** What a transaction is about: the payee, else its categories, else its description. */
function titleOf(x) {
  if (x.payee) return x.payee;
  if (x.kind === "transfer") {
    const from = x.lines.find((l) => num(l.amount) < 0);
    const to = x.lines.find((l) => num(l.amount) > 0);
    return `${leaf(from?.account.path)} → ${leaf(to?.account.path)}`;
  }
  const cats = categories(x);
  return cats.length ? cats.join(L("listSep")) : x.description ?? L(`kind.${x.kind}`);
}
const leaf = (path) => String(path ?? "?").split(":").slice(1).join(":") || String(path ?? "?");
function categories(x) {
  const type = x.kind === "income" ? "income" : "expense";
  return [...new Set(x.lines.filter((l) => l.account.type === type).map((l) => leaf(l.account.path)))];
}
function fundingOf(x) {
  const sign = x.kind === "income" ? 1 : -1;
  const line = x.lines.find((l) => HOLDERS.includes(l.account.type) && Math.sign(num(l.amount)) === sign);
  return line ? leaf(line.account.path) : "";
}
function signedAmount(x) {
  if (x.kind === "expense") return `-${x.amount}`;
  if (x.kind === "income") return x.amount;
  return x.amount;
}

function thumb(x) {
  const first = x.attachments?.find((a) => a.kind !== "document");
  if (first?.urls?.thumb) return `<img class="lg-thumb" src="${esc(first.urls.thumb)}" alt="${Lh("receiptThumb")}" loading="lazy">`;
  const initialChar = [...(titleOf(x) || "?")][0];
  return `<span class="dot lg-dot ${KIND_TONE[x.kind]}" aria-hidden="true">${esc(initialChar)}</span>`;
}

function txnRow(x, { showDate = false } = {}) {
  const meta = [x.kind === "expense" || x.kind === "income" ? [categories(x).join(L("listSep")), fundingOf(x)].filter(Boolean).join(" · ") : L(`kind.${x.kind}`)];
  if (showDate) meta.push(x.date.slice(5));
  if (x.recordedBy) meta.push(x.recordedVia && x.recordedVia !== "Web" ? L("byVia", { who: x.recordedBy, via: x.recordedVia }) : x.recordedBy);
  return `<button type="button" class="list-row lg-row" data-txn="${esc(x.id)}">
    ${thumb(x)}
    <span class="text"><span class="title">${esc(titleOf(x))}</span><span class="meta">${esc(meta.filter(Boolean).join(" · "))}</span></span>
    <span class="lg-amount ${KIND_TONE[x.kind]}">${esc(money(signedAmount(x), x.currency, { sign: x.kind === "income" }))}</span>
  </button>`;
}

async function loadAccounts(spaceId, includeArchived = false) {
  return tool(spaceId, "list_accounts", { includeArchived });
}

/** <option>s of accounts of some types, labelled by path below the type. */
function accountOptions(accounts, types, selected) {
  const base = accounts.find((a) => a.type === "expense")?.currency;
  return accounts
    .filter((a) => types.includes(a.type) && !a.archived)
    .map((a) => `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${" ".repeat(a.depth)}${esc(a.name)}${HOLDERS.includes(a.type) && a.currency !== base ? ` (${esc(a.currency)})` : ""}</option>`)
    .join("");
}

async function uploadBlob(spaceId, file) {
  const res = await fetch(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? t("common.requestFailed", { status: res.status }));
  return data.blobId;
}

function undoable(ctx, message, after) {
  toast(message, {
    action: t("common.undo"),
    onAction: async () => {
      try {
        await tool(ctx.spaceId, "undo_last");
        toast(t("common.undone"), { timeout: 2500 });
        after?.();
      } catch (error) {
        toastError(error);
      }
    },
  });
}

// Record one: the sheet -------------------------------------------------------------------

/**
 * Add or edit a transaction. Shortcut forms only (expense / income / transfer, optionally split);
 * journal entries can be edited for their details, their lines through an agent.
 */
async function entrySheet(ctx, { existing = null, onDone } = {}) {
  const { spaceId, space, you } = ctx;
  const today = spaceNow(space.timezone).slice(0, 10);
  const { accounts } = await loadAccounts(spaceId);
  const defaults = space.settings?.defaultAccounts ?? {};
  const shortcut = !existing || ["expense", "income", "transfer"].includes(existing.kind);
  let kind = existing?.kind && shortcut ? existing.kind : "expense";
  const recent = await tool(spaceId, "list_transactions", { limit: 50 }).catch(() => ({ transactions: [] }));
  const usage = new Map();
  for (const x of recent.transactions) for (const l of x.lines) usage.set(l.account.id, (usage.get(l.account.id) ?? 0) + 1);

  const existingItems = existing && shortcut && kind !== "transfer" ? existing.lines.filter((l) => l.account.type === (kind === "income" ? "income" : "expense")) : [];
  const existingFunding = existing ? existing.lines.find((l) => HOLDERS.includes(l.account.type) && (kind === "income" ? num(l.amount) > 0 : num(l.amount) < 0)) : null;
  const existingTo = existing?.kind === "transfer" ? existing.lines.find((l) => num(l.amount) > 0) : null;
  let split = existingItems.length > 1;
  let category = existingItems[0]?.account.id ?? null;
  const pending = [];

  const catButtons = (type) => {
    const list = accounts.filter((a) => a.type === type && !a.archived);
    list.sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || a.path.localeCompare(b.path));
    return list.map((a) => `<button type="button" class="choice-btn lg-cat" data-value="${esc(a.id)}" aria-pressed="${a.id === category}">${esc(leaf(a.path))}</button>`).join("");
  };
  const itemRow = (type, item = {}) => `<div class="lg-item">
      <select class="input" data-item-account aria-label="${Lh("category")}">${accountOptions(accounts, [type], item.account?.id)}</select>
      <input class="input" data-item-amount inputmode="decimal" value="${esc(item.amount ?? "")}" placeholder="0.00" aria-label="${Lh("amount")}">
      <input class="input" data-item-memo value="${esc(item.memo ?? "")}" placeholder="${Lh("memo")}" aria-label="${Lh("memo")}">
      <button type="button" class="icon-btn" data-item-remove aria-label="${Lh("removeLine")}">${icon("close", 16)}</button>
    </div>`;

  const body = `
    ${shortcut ? `<div class="seg block" role="radiogroup" aria-label="${Lh("kindLabel")}" data-group="kind">
      ${["expense", "income", "transfer"].map((k) => `<button type="button" role="radio" data-value="${k}" aria-checked="${k === kind}">${Lh(`kind.${k}`)}</button>`).join("")}
    </div>` : `<p class="small muted">${Lh("journalEditHint")}</p>`}
    ${shortcut ? `<label class="field">${Lh("amount")}
      <span class="lg-amount-input"><span aria-hidden="true">${esc(SYMBOLS[space.settings?.baseCurrency ?? "CNY"] ?? "")}</span>
      <input name="amount" inputmode="decimal" required value="${esc(existing?.amount ?? "")}" placeholder="0.00" autocomplete="off"></span></label>` : ""}
    <div data-cats></div>
    <div class="stack-sm" data-split hidden>
      <div class="lg-items" data-items></div>
      <div class="row spread"><button type="button" class="link-btn" data-add-item>${icon("plus", 16)} ${Lh("addLine")}</button><span class="small" data-split-sum></span></div>
    </div>
    <div class="form-grid two">
      ${shortcut ? `<label class="field" data-funding-label>${Lh("paidWith")}<select class="input" name="funding"></select></label>
      <label class="field" data-to hidden>${Lh("transferTo")}<select class="input" name="to">${accountOptions(accounts, HOLDERS, existingTo?.account.id)}</select></label>` : ""}
      <label class="field">${Lh("date")}<input type="date" name="date" value="${esc(existing?.date ?? today)}" max="9999-12-31"></label>
      <label class="field">${Lh("payee")}<input name="payee" maxlength="100" value="${esc(existing?.payee ?? "")}" placeholder="${Lh("payeePlaceholder")}"></label>
      <label class="field">${Lh("tags")}<input name="tags" value="${esc((existing?.tags ?? []).join(" "))}" placeholder="${Lh("tagsPlaceholder")}"></label>
      <label class="field">${Lh("note")}<input name="note" maxlength="500" value="${esc(existing?.note ?? "")}"></label>
    </div>
    ${!existing ? `<div class="row" style="gap:8px">
      <label class="btn secondary sm lg-photo">${icon("plus", 16)} ${Lh("snapReceipt")}<input type="file" accept="image/*,application/pdf" multiple hidden data-photo></label>
      ${shortcut ? `<button type="button" class="btn secondary sm" data-split-toggle>${Lh("splitLines")}</button>` : ""}
      <span class="small muted" data-photo-status></span>
    </div>
    <p class="small muted">${Lh("webPhotoHint")}</p>` : shortcut ? `<button type="button" class="link-btn" data-split-toggle>${Lh("splitLines")}</button>` : ""}`;

  openSheet({
    title: existing ? L("editTitle") : L("addTitle"),
    submitLabel: L("save"),
    body,
    onMount(dialog, form) {
      const cats = $("[data-cats]", form);
      const items = $("[data-items]", form);
      const funding = $("[name=funding]", form);
      const renderKind = () => {
        if (!shortcut) return;
        const type = kind === "income" ? "income" : "expense";
        $("[data-to]", form).hidden = kind !== "transfer";
        $("[data-funding-label]", form).firstChild.textContent = kind === "income" ? L("receivedIn") : kind === "transfer" ? L("transferFrom") : L("paidWith");
        const fallback = existingFunding?.account.id ?? defaults[you.userId];
        funding.innerHTML = accountOptions(accounts, HOLDERS, fallback);
        const toggle = $("[data-split-toggle]", form);
        toggle?.toggleAttribute("hidden", kind === "transfer");
        if (toggle) toggle.textContent = L(split ? "oneLine" : "splitLines");
        $("[data-split]", form).hidden = !split || kind === "transfer";
        if (kind === "transfer") {
          cats.innerHTML = "";
          return;
        }
        if (split) {
          cats.innerHTML = "";
          if (!items.children.length) items.innerHTML = (existingItems.length ? existingItems : [{}, {}]).map((item) => itemRow(type, item)).join("");
          updateSum();
        } else {
          cats.innerHTML = `<div class="field"><span>${Lh(type === "income" ? "source" : "category")}</span><div class="lg-chips">${catButtons(type)}</div></div>`;
          choiceGroup(cats, { onChange: (v) => (category = v) });
        }
      };
      const updateSum = () => {
        const sum = $$("[data-item-amount]", items).reduce((n, el) => n + (num(el.value) || 0), 0);
        const total = num($("[name=amount]", form)?.value);
        const out = $("[data-split-sum]", form);
        out.textContent = L("splitSum", { sum: sum.toFixed(2), total: Number.isFinite(total) ? total.toFixed(2) : "—" });
        out.classList.toggle("lg-bad", Number.isFinite(total) && Math.abs(sum - total) > 0.001);
      };
      if (shortcut) {
        choiceGroup($("[data-group=kind]", form), {
          attr: "aria-checked",
          onChange: (v) => {
            kind = v;
            items.innerHTML = "";
            category = null;
            renderKind();
          },
        });
      }
      form.addEventListener("input", (e) => e.target.matches("[data-item-amount], [name=amount]") && split && updateSum());
      form.addEventListener("click", (e) => {
        if (e.target.closest("[data-split-toggle]")) {
          split = !split;
          renderKind();
        } else if (e.target.closest("[data-add-item]")) {
          items.insertAdjacentHTML("beforeend", itemRow(kind === "income" ? "income" : "expense"));
        } else if (e.target.closest("[data-item-remove]")) {
          e.target.closest(".lg-item").remove();
          updateSum();
        }
      });
      $("[data-photo]", form)?.addEventListener("change", async (e) => {
        const status = $("[data-photo-status]", form);
        const files = [...e.target.files];
        for (const file of files) {
          status.textContent = L("uploading");
          try {
            pending.push(await uploadBlob(spaceId, file));
            status.textContent = L("photosReady", { n: pending.length });
          } catch (error) {
            status.textContent = error.message;
          }
        }
      });
      renderKind();
      // onMount runs before showModal(); focus once the dialog is open.
      setTimeout(() => $("[name=amount]", form)?.focus());
    },
    async onSubmit(form) {
      const data = new FormData(form);
      const tags = String(data.get("tags") ?? "").split(/[\s,，]+/).map((s) => s.replace(/^#/, "")).filter(Boolean);
      const input = {
        date: data.get("date") || today,
        tags,
        ...(existing
          ? { payee: data.get("payee") || null, note: data.get("note") || null }
          : { ...(data.get("payee") ? { payee: data.get("payee") } : {}), ...(data.get("note") ? { note: data.get("note") } : {}) }),
      };
      if (shortcut) {
        Object.assign(input, { kind, amount: String(data.get("amount")).trim(), fundingAccount: data.get("funding") });
        if (kind === "transfer") input.account = data.get("to");
        else if (split) {
          input.items = $$(".lg-item", form)
            .map((row) => ({ account: $("[data-item-account]", row).value, amount: $("[data-item-amount]", row).value.trim(), memo: $("[data-item-memo]", row).value.trim() || undefined }))
            .filter((i) => i.amount);
        } else {
          if (!category) throw new Error(L(kind === "income" ? "pickSource" : "pickCategory"));
          input.account = category;
        }
      }
      if (existing) {
        await tool(spaceId, "update_transaction", { transactionId: existing.id, ...input });
        undoable(ctx, L("updated"), onDone);
      } else {
        if (pending.length) input.attachmentBlobIds = pending;
        try {
          await tool(spaceId, "add_transaction", input);
        } catch (error) {
          if (error.code !== "conflict" || !/receipt/i.test(error.message)) throw error;
          if (!(await confirmDialog({ title: L("duplicateTitle"), body: error.message, confirmLabel: L("recordAnyway") }))) return;
          await tool(spaceId, "add_transaction", { ...input, allowDuplicate: true });
        }
        undoable(ctx, L("recorded"), onDone);
      }
      onDone?.();
    },
  });
}

// Detail ---------------------------------------------------------------------------------

async function detailSheet(ctx, id, { onDone, upload = false } = {}) {
  const { spaceId, you } = ctx;
  const { transaction: x } = await tool(spaceId, "get_transaction", { transactionId: id });
  const canEdit = !x.deleted && (x.recordedById === you.userId ? atLeast(you.role, "member") : atLeast(you.role, "admin"));
  const base = ctx.space.settings?.baseCurrency ?? "CNY";
  const lines = x.lines
    .map((l) => `<div class="row spread lg-line"><span><span>${esc(l.account.path)}</span>${l.memo ? `<span class="small muted lg-memo">${esc(l.memo)}</span>` : ""}</span>
      <span class="num">${esc(money(l.amount, l.currency, { sign: num(l.amount) > 0 }))}${l.baseAmount ? ` <span class="small muted">(${esc(money(l.baseAmount, base))})</span>` : ""}</span></div>`)
    .join("");
  const photos = (x.attachments ?? [])
    .map((a) => `<span class="lg-att">${a.kind === "document"
      ? `<a class="lg-pdf" href="${esc(a.urls.orig)}" target="_blank" rel="noopener">${icon("link", 22)}<span>PDF</span></a>`
      : `<a href="${esc(a.urls.display)}" target="_blank" rel="noopener"><img src="${esc(a.urls.thumb)}" alt="${Lh("receiptThumb")}"></a>`}
      ${canEdit ? `<button type="button" class="icon-btn sm" data-remove-att="${esc(a.blobId)}" aria-label="${Lh("removeAttachment")}">${icon("close", 14)}</button>` : ""}</span>`)
    .join("");
  const dialog = openSheet({
    title: titleOf(x),
    body: `<div class="lg-detail-head"><span class="lg-big ${KIND_TONE[x.kind]}">${esc(money(signedAmount(x), x.currency, { sign: x.kind === "income" }))}</span>
        <span class="small muted">${esc(L(`kind.${x.kind}`))} · ${esc(x.date)}${x.time ? ` ${esc(x.time)}` : ""}</span>
        ${x.tags.length ? `<span class="row">${x.tags.map((tag) => `<span class="chip">#${esc(tag)}</span>`).join("")}</span>` : ""}</div>
      <section class="stack-sm"><h3 class="section-title">${Lh("lines")}</h3>${lines}</section>
      <section class="stack-sm"><div class="row spread"><h3 class="section-title">${Lh("attachments", { n: x.attachments?.length ?? 0 })}</h3>
        ${canEdit ? `<label class="link-btn">${icon("plus", 16)} ${Lh("addAttachment")}<input type="file" accept="image/*,application/pdf" multiple hidden data-add-att></label>` : ""}</div>
        <div class="lg-atts">${photos || `<span class="small muted">${Lh("noAttachments")}</span>`}</div></section>
      ${x.note ? `<p>${esc(x.note)}</p>` : ""}
      <p class="small muted">${esc(L("recordedLine", { who: x.recordedBy ?? "?", via: x.recordedVia }))}</p>
      ${canEdit ? `<div class="form-actions"><button type="button" class="btn secondary" data-edit>${Lh("edit")}</button><button type="button" class="btn danger" data-delete>${icon("trash", 16)} ${Lh("delete")}</button></div>` : ""}`,
    onMount(d) {
      $("[data-edit]", d)?.addEventListener("click", () => {
        d.close();
        entrySheet(ctx, { existing: x, onDone });
      });
      $("[data-delete]", d)?.addEventListener("click", async () => {
        try {
          await tool(spaceId, "delete_transaction", { transactionId: x.id });
          d.close();
          undoable(ctx, L("deleted"), onDone);
          onDone?.();
        } catch (error) {
          toastError(error);
        }
      });
      for (const button of $$("[data-remove-att]", d)) {
        button.addEventListener("click", async () => {
          try {
            await tool(spaceId, "remove_attachment", { transactionId: x.id, blobId: button.dataset.removeAtt });
            d.close();
            undoable(ctx, L("attachmentRemoved"), onDone);
            detailSheet(ctx, id, { onDone });
          } catch (error) {
            toastError(error);
          }
        });
      }
      const input = $("[data-add-att]", d);
      input?.addEventListener("change", async () => {
        try {
          const ids = [];
          for (const file of input.files) ids.push(await uploadBlob(spaceId, file));
          await tool(spaceId, "add_attachment", { transactionId: x.id, attachmentBlobIds: ids, allowDuplicate: true });
          d.close();
          toast(L("attachmentAdded"), { timeout: 2500 });
          onDone?.();
          detailSheet(ctx, id, { onDone });
        } catch (error) {
          toastError(error);
        }
      });
      if (upload) input?.click();
    },
  });
  return dialog;
}

function wireRows(ctx, root, refresh) {
  root.addEventListener("click", (e) => {
    const row = e.target.closest("[data-txn]");
    if (row) detailSheet(ctx, row.dataset.txn, { onDone: refresh }).catch(toastError);
  });
}

function fab(ctx, refresh) {
  if (!atLeast(ctx.you.role, "member")) return "";
  setTimeout(() => $("[data-fab]")?.addEventListener("click", () => entrySheet(ctx, { onDone: refresh }).catch(toastError)));
  return `<button type="button" class="btn lg-fab" data-fab>${icon("plus", 20)} ${Lh("addOne")}</button>`;
}

// Home -----------------------------------------------------------------------------------

function renderHome(ctx) {
  const { spaceId, space, root } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const refresh = async () => {
    const today = spaceNow(space.timezone).slice(0, 10);
    const [now, last, recent] = await Promise.all([
      tool(spaceId, "get_balances", { asOf: today }),
      tool(spaceId, "get_balances", { from: firstOf(shiftMonth(today, -1)), asOf: shiftMonth(today, -1) }),
      tool(spaceId, "list_transactions", { limit: 10 }),
    ]);
    const spent = num(now.totals.expenses);
    const diff = spent - num(last.totals.expenses);
    const top = now.categories.filter((c) => c.type === "expense" && c.depth === 0 && num(c.balance) > 0).sort((a, b) => num(b.balance) - num(a.balance)).slice(0, 5);
    const max = Math.max(1, ...top.map((c) => num(c.balance)));
    $("#lg-summary").innerHTML = `<div class="row spread"><h2 class="section-title">${Lh("monthSpent", { month: monthLabel(today) })}</h2>
        <span class="small muted">${esc(diff === 0 ? "" : L(diff < 0 ? "lessThanLast" : "moreThanLast", { amount: round(String(Math.abs(diff)), base) }))}</span></div>
      <div class="lg-hero">${esc(money(now.totals.expenses, base))}</div>
      <div class="lg-facts">
        <div><span class="label">${Lh("income")}</span><span class="value in">${esc(round(now.totals.income, base))}</span></div>
        <div><span class="label">${Lh("net")}</span><span class="value">${esc(round(now.totals.net, base))}</span></div>
        <div><span class="label">${Lh("netWorth")}</span><span class="value">${esc(round(now.totals.netWorth, base))}</span></div>
      </div>`;
    $("#lg-top").innerHTML = `<h2 class="section-title">${Lh("topCategories")}</h2>${
      top.length
        ? `<div class="lg-bars">${top
            .map((c) => `<a class="lg-bar" href="/spaces/${spaceId}/transactions?account=${encodeURIComponent(c.id)}&month=${monthOf(today)}"><span>${esc(c.name)}</span>
              <span class="track"><span style="width:${Math.round((num(c.balance) / max) * 100)}%"></span></span><span class="num">${esc(round(c.balance, base))}</span></a>`)
            .join("")}</div>`
        : `<p class="small muted">${Lh("nothingYet")}</p>`
    }`;
    $("#lg-recent").innerHTML = `<div class="card-head"><h2>${Lh("recent")}</h2><a class="small" href="/spaces/${spaceId}/transactions">${Lh("allTransactions")}</a></div>
      <div class="list">${recent.transactions.map((x) => txnRow(x, { showDate: true })).join("") || `<div class="list-empty">${Lh("emptyHint")}</div>`}</div>`;
    await renderPlan(ctx, $("#lg-plan"), () => refresh());
  };
  root.innerHTML = `<div class="stack lg-home">
    <section class="card stack-sm" id="lg-summary"><div class="skeleton" style="height:120px"></div></section>
    <section class="card stack-sm" id="lg-plan" hidden></section>
    <div class="cols">
      <section class="card stack-sm main" id="lg-top"></section>
      <section class="card flush side" id="lg-recent"></section>
    </div>
    ${fab(ctx, () => refresh())}
  </div>`;
  wireRows(ctx, root, () => refresh());
  if (new URLSearchParams(location.search).get("add") && atLeast(ctx.you.role, "member")) entrySheet(ctx, { onDone: () => refresh() }).catch(toastError);
  return { refresh };
}

// Transactions ---------------------------------------------------------------------------

function renderTransactions(ctx) {
  const { spaceId, space, root } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const params = new URLSearchParams(location.search);
  const today = spaceNow(space.timezone).slice(0, 10);
  const state = { month: params.get("month") ?? monthOf(today), account: params.get("account") ?? "", query: "", tag: params.get("tag") ?? "" };
  let accounts = [];
  root.innerHTML = `<div class="stack" style="max-width:820px">
    <div class="page-head"><div><h1>${Lh("view.transactions")}</h1><p class="sub" id="lg-month-sub"></p></div>
      ${atLeast(ctx.you.role, "member") ? `<button type="button" class="btn secondary sm" id="lg-import">${Lh("import.title")}</button>` : ""}</div>
    <div class="lg-filters">
      <input type="month" class="input" id="lg-month" value="${esc(state.month)}" aria-label="${Lh("month")}">
      <select class="input" id="lg-account" aria-label="${Lh("account")}"><option value="">${Lh("allAccounts")}</option></select>
      <input type="search" class="input" id="lg-query" placeholder="${Lh("search")}" aria-label="${Lh("search")}">
    </div>
    <section class="card flush"><div class="list" id="lg-list"><div class="list-empty">${th("common.loading")}</div></div></section>
    ${fab(ctx, () => refresh())}
  </div>`;
  const refresh = async () => {
    if (!accounts.length) {
      accounts = (await loadAccounts(spaceId)).accounts;
      $("#lg-account").insertAdjacentHTML("beforeend", accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === state.account ? "selected" : ""}>${esc(a.path)}</option>`).join(""));
    }
    const [y, m] = state.month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const input = { from: `${state.month}-01`, to: `${state.month}-${String(last).padStart(2, "0")}`, limit: 200 };
    if (state.account) input.account = state.account;
    if (state.query) input.query = state.query;
    if (state.tag) input.tag = state.tag;
    const { transactions } = await tool(spaceId, "list_transactions", input);
    const spent = transactions.filter((x) => x.kind === "expense").reduce((n, x) => n + num(x.baseAmount), 0);
    $("#lg-month-sub").textContent = L("monthSummary", { n: transactions.length, amount: money(spent.toFixed(2), base) });
    const rows = [];
    let day = null;
    for (const x of transactions) {
      if (x.date !== day) {
        day = x.date;
        const dayOut = transactions.filter((y) => y.date === day && y.kind === "expense").reduce((n, y) => n + num(y.baseAmount), 0);
        rows.push(`<div class="list-group row spread"><span>${esc(dayLabel(day, today))}</span><span>${dayOut ? esc(money(`-${dayOut.toFixed(2)}`, base)) : ""}</span></div>`);
      }
      rows.push(txnRow(x));
    }
    $("#lg-list").innerHTML = rows.join("") || `<div class="list-empty">${Lh("noMatches")}</div>`;
  };
  $("#lg-month").addEventListener("change", (e) => {
    state.month = e.target.value || monthOf(today);
    refresh().catch(toastError);
  });
  $("#lg-account").addEventListener("change", (e) => {
    state.account = e.target.value;
    refresh().catch(toastError);
  });
  let timer;
  $("#lg-query").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.query = e.target.value.trim();
      refresh().catch(toastError);
    }, 300);
  });
  wireRows(ctx, root, () => refresh());
  $("#lg-import")?.addEventListener("click", () => importSheet(ctx, () => refresh()).catch(toastError));
  const upload = params.get("upload");
  if (upload) detailSheet(ctx, upload, { onDone: () => refresh(), upload: true }).catch(toastError);
  return { refresh };
}

// Import ---------------------------------------------------------------------------------

const toImportRows = (text, options) => mapRows(text, options, { noHeader: L("import.noHeader") });

async function readText(file) {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    // Alipay exports are GBK.
    return new TextDecoder("gbk").decode(buffer);
  }
}

async function importSheet(ctx, onDone) {
  const { spaceId } = ctx;
  const { accounts } = await loadAccounts(spaceId);
  const find = (type, name) => accounts.find((a) => a.type === type && a.name === name)?.id;
  let parsed = null;
  let text = null;
  const options = () => ({
    funding: $("[name=funding]", dialog).value,
    expenseCategory: $("[name=expenseCategory]", dialog).value,
    incomeCategory: $("[name=incomeCategory]", dialog).value,
  });
  const dialog = openSheet({
    title: L("import.title"),
    submitLabel: L("import.submit"),
    body: `<p class="small muted">${Lh("import.hint")}</p>
      <label class="field">${Lh("import.file")}<input type="file" name="file" accept=".csv,text/csv" required></label>
      <div class="form-grid two">
        <label class="field">${Lh("import.funding")}<select class="input" name="funding">${accountOptions(accounts, HOLDERS)}</select></label>
        <label class="field">${Lh("import.expenseCategory")}<select class="input" name="expenseCategory">${accountOptions(accounts, ["expense"], find("expense", "其他支出") ?? find("expense", "Other expenses"))}</select></label>
        <label class="field">${Lh("import.incomeCategory")}<select class="input" name="incomeCategory">${accountOptions(accounts, ["income"], find("income", "其他收入") ?? find("income", "Other income"))}</select></label>
      </div>
      <p class="small" data-preview></p>`,
    onMount(d, form) {
      const preview = async () => {
        const file = $("[name=file]", form).files[0];
        if (!file) return;
        const out = $("[data-preview]", form);
        try {
          const first = text === null;
          text = await readText(file);
          if (first) {
            const source = text.includes("交易单号") ? "wechat" : text.includes("交易订单号") ? "alipay" : "csv";
            const wallet = source === "wechat" ? find("asset", "微信") ?? find("asset", "WeChat Pay") : source === "alipay" ? find("asset", "支付宝") ?? find("asset", "Alipay") : null;
            if (wallet) $("[name=funding]", form).value = wallet;
          }
          parsed = toImportRows(text, options());
          if (!parsed.rows.length) throw new Error(L("import.empty"));
          const r = await tool(spaceId, "import_transactions", { transactions: parsed.rows.slice(0, 1000), atomic: false, dryRun: true });
          out.classList.remove("lg-bad");
          out.textContent = L("import.preview", { source: L(`import.source.${parsed.source}`), n: r.wouldImport, dup: r.duplicates, bad: r.invalid });
        } catch (error) {
          parsed = null;
          text = null;
          out.classList.add("lg-bad");
          out.textContent = error.message;
        }
      };
      form.addEventListener("change", () => preview());
    },
    async onSubmit() {
      if (!parsed) throw new Error(L("import.pickFile"));
      // Re-map with the account and categories chosen last.
      const rows = toImportRows(text, options()).rows;
      const r = await tool(spaceId, "import_transactions", { transactions: rows.slice(0, 1000), atomic: false });
      undoable(ctx, L("import.done", { n: r.imported, dup: r.duplicates }), onDone);
      onDone?.();
    },
  });
}

// Accounts -------------------------------------------------------------------------------

function renderAccounts(ctx) {
  const { spaceId, space, root, you } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const isAdmin = atLeast(you.role, "admin");
  root.innerHTML = `<div class="stack" style="max-width:820px">
    <div class="page-head"><div><h1>${Lh("view.accounts")}</h1></div>
      ${atLeast(you.role, "member") ? `<button type="button" class="btn sm" id="lg-new-account">${icon("plus", 16)} ${Lh("newAccount")}</button>` : ""}</div>
    <section class="card lg-facts" id="lg-worth"></section>
    <div class="stack" id="lg-groups"></div>
  </div>`;
  const refresh = async () => {
    const today = spaceNow(space.timezone).slice(0, 10);
    const [balances, listed, checks] = await Promise.all([tool(spaceId, "get_balances", { asOf: today }), loadAccounts(spaceId, isAdmin), tool(spaceId, "list_assertions")]);
    const checkOf = new Map(checks.assertions.map((c) => [c.accountId, c]));
    const canWrite = atLeast(you.role, "member");
    $("#lg-worth").innerHTML = `<div><span class="label">${Lh("assets")}</span><span class="value">${esc(round(balances.totals.assets, base))}</span></div>
      <div><span class="label">${Lh("liabilities")}</span><span class="value">${esc(round(balances.totals.liabilities, base))}</span></div>
      <div><span class="label">${Lh("netWorth")}</span><span class="value strong">${esc(round(balances.totals.netWorth, base))}</span></div>`;
    const groups = ["asset", "liability", "expense", "income", "equity"].map((type) => {
      const rows = listed.accounts.filter((a) => a.type === type);
      if (!rows.length) return "";
      return `<section class="card flush"><div class="card-head"><h2>${Lh(`type.${type}`)}</h2>${type === "expense" || type === "income" ? `<span class="small muted">${Lh("thisMonthNote")}</span>` : ""}</div>
        <div class="list">${rows
          .map((a) => {
            const shown = type === "expense" || type === "income" ? balances.categories.find((c) => c.id === a.id)?.balance ?? "0" : a.balance;
            const c = checkOf.get(a.id);
            const badge = c ? `<span class="chip ${c.ok ? "ok" : "lg-off"}" title="${esc(c.date)}">${c.ok ? Lh("reconciledOn", { date: c.date.slice(5) }) : Lh("offBy", { amount: money(c.difference, c.currency) })}</span>` : "";
            const reconcile = HOLDERS.includes(type) && canWrite && !a.archived ? `<button type="button" class="icon-btn" data-reconcile="${esc(a.id)}" aria-label="${Lh("reconcileAccount", { name: a.name })}">${icon("check", 18)}</button>` : "";
            return `<div class="list-row divided lg-acct${a.archived ? " archived" : ""}">
              <a class="text" style="padding-left:${a.depth * 16}px" href="/spaces/${spaceId}/transactions?account=${encodeURIComponent(a.id)}"><span class="title">${esc(a.name)}${a.archived ? ` <span class="chip">${Lh("archived")}</span>` : ""}</span></a>
              ${badge}<span class="num ${a.depth ? "muted" : ""}">${esc(money(shown, a.currency))}</span>${reconcile}
              ${isAdmin ? `<button type="button" class="icon-btn" data-edit-account="${esc(a.id)}" aria-label="${Lh("editAccount", { name: a.name })}">${icon("more", 18)}</button>` : ""}
            </div>`;
          })
          .join("")}</div></section>`;
    });
    $("#lg-groups").innerHTML = groups.join("");
    for (const button of $$("[data-reconcile]", root)) {
      button.addEventListener("click", () => reconcileSheet(ctx, listed.accounts.find((a) => a.id === button.dataset.reconcile), refresh));
    }
    for (const button of $$("[data-edit-account]", root)) {
      button.addEventListener("click", () => accountSheet(ctx, listed.accounts.find((a) => a.id === button.dataset.editAccount), listed.accounts, refresh));
    }
  };
  $("#lg-new-account")?.addEventListener("click", async () => accountSheet(ctx, null, (await loadAccounts(spaceId)).accounts, refresh));
  return { refresh };
}

function reconcileSheet(ctx, account, onDone) {
  const { spaceId, space } = ctx;
  const today = spaceNow(space.timezone).slice(0, 10);
  openSheet({
    title: L("reconcileTitle", { name: account.path }),
    submitLabel: L("reconcileCheck"),
    body: `<p class="small muted">${Lh(account.type === "liability" ? "reconcileHintCard" : "reconcileHint")}</p>
      <div class="form-grid two">
        <label class="field">${Lh("reconcileBalance")}<input name="balance" inputmode="decimal" required placeholder="0.00"></label>
        <label class="field">${Lh("date")}<input type="date" name="date" value="${esc(today)}"></label>
      </div>`,
    async onSubmit(form) {
      const data = new FormData(form);
      const { assertion } = await tool(spaceId, "assert_balance", { account: account.id, balance: String(data.get("balance")).trim(), date: data.get("date") || today });
      toast(assertion.ok ? L("reconcileOk") : L("reconcileOff", { amount: money(assertion.difference, assertion.currency) }), { error: !assertion.ok, timeout: 6000 });
      onDone();
    },
  });
}

function accountSheet(ctx, account, accounts, onDone) {
  const { spaceId } = ctx;
  const type = account?.type ?? "expense";
  const parents = (t) => `<option value="">${Lh("topLevel")}</option>${accountOptions(accounts.filter((a) => a.id !== account?.id), [t], account?.parentId)}`;
  openSheet({
    title: account ? account.path : L("newAccount"),
    submitLabel: L("save"),
    body: `<div class="form-grid two">
      <label class="field">${Lh("accountName")}<input name="name" required maxlength="40" value="${esc(account?.name ?? "")}"></label>
      ${account ? "" : `<label class="field">${Lh("accountType")}<select class="input" name="type">${["expense", "income", "asset", "liability"].map((t) => `<option value="${t}">${Lh(`type.${t}`)}</option>`).join("")}</select></label>`}
      <label class="field">${Lh("parent")}<select class="input" name="parent">${parents(type)}</select></label>
      ${account ? "" : `<label class="field" data-holder hidden>${Lh("openingBalance")}<input name="openingBalance" inputmode="decimal" placeholder="0.00"></label>`}
    </div>
    ${account ? `<label class="row"><input type="checkbox" name="archived" ${account.archived ? "checked" : ""}> ${Lh("archiveAccount")}</label>` : ""}`,
    onMount(d, form) {
      const typeSelect = $("[name=type]", form);
      typeSelect?.addEventListener("change", () => {
        $("[name=parent]", form).innerHTML = parents(typeSelect.value);
        $("[data-holder]", form).hidden = !HOLDERS.includes(typeSelect.value);
      });
    },
    async onSubmit(form) {
      const data = new FormData(form);
      if (account) {
        await tool(spaceId, "update_account", { account: account.id, name: data.get("name"), parent: data.get("parent") || null, archived: data.get("archived") === "on" });
        undoable(ctx, L("accountSaved"), onDone);
      } else {
        const input = { name: data.get("name"), type: data.get("type") };
        if (data.get("parent")) input.parent = data.get("parent");
        if (data.get("openingBalance")) input.openingBalance = String(data.get("openingBalance")).trim();
        await tool(spaceId, "create_account", input);
        undoable(ctx, L("accountSaved"), onDone);
      }
      onDone();
    },
  });
}

// Budgets & bills ---------------------------------------------------------------------------

function budgetBars(budgets, base) {
  return `<div class="lg-bars wide">${budgets
    .map((b) => `<span class="lg-bar${b.percent >= 100 ? " over" : ""}"><span>${esc(b.name)}</span>
      <span class="track"><span style="width:${Math.min(100, b.percent)}%"></span></span><span class="num">${esc(round(b.spent, base))} / ${esc(round(b.budget, base))}</span><span class="num muted">${b.percent}%</span></span>`)
    .join("")}</div>`;
}

async function renderPlan(ctx, box, refresh) {
  const { spaceId, space, you } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const [{ budgets }, { recurring }] = await Promise.all([tool(spaceId, "get_budgets"), tool(spaceId, "list_recurring")]);
  const soon = recurring.filter((r) => r.dueInDays <= 7);
  const canWrite = atLeast(you.role, "member");
  if (!budgets.length && !soon.length && !canWrite) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = `${budgets.length ? `<h2 class="section-title">${Lh("budgets")}</h2>${budgetBars(budgets, base)}` : ""}
    <div class="row spread"><h2 class="section-title">${Lh("bills.upcoming")}</h2>${canWrite ? `<button type="button" class="link-btn" data-bills>${Lh("bills.manage")}</button>` : ""}</div>
    ${soon.length
      ? `<div class="list">${soon
          .map((r) => `<div class="list-row divided"><span class="text"><span class="title">${esc(r.name)}${r.amount ? ` · ${esc(money(r.amount, base))}` : ""}</span>
              <span class="meta ${r.dueInDays < 0 ? "lg-bad" : ""}">${esc(r.dueInDays < 0 ? L("bills.overdue", { n: -r.dueInDays }) : r.dueInDays === 0 ? L("bills.today") : L("bills.inDays", { n: r.dueInDays }))} · ${esc(r.nextDate)}</span></span>
              ${canWrite ? `<button type="button" class="btn sm secondary" data-record="${esc(r.id)}">${Lh("bills.record")}</button>` : ""}</div>`)
          .join("")}</div>`
      : `<p class="small muted">${Lh("bills.none")}</p>`}`;
  for (const button of $$("[data-record]", box)) {
    button.addEventListener("click", async () => {
      try {
        await tool(spaceId, "record_recurring", { recurringId: button.dataset.record });
        undoable(ctx, L("recorded"), refresh);
        refresh();
      } catch (error) {
        toastError(error);
      }
    });
  }
  $("[data-bills]", box)?.addEventListener("click", () => billsSheet(ctx, recurring, refresh).catch(toastError));
}

async function billsSheet(ctx, recurring, refresh) {
  const { spaceId, space } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const { accounts } = await loadAccounts(spaceId);
  const today = spaceNow(space.timezone).slice(0, 10);
  const defaults = space.settings?.defaultAccounts ?? {};
  openSheet({
    title: L("bills.title"),
    submitLabel: L("bills.add"),
    body: `<div class="list">${recurring
      .map((r) => `<div class="list-row divided"><span class="text"><span class="title">${esc(r.name)}${r.amount ? ` · ${esc(money(r.amount, base))}` : ""}</span>
          <span class="meta">${esc(L(`bills.every.${r.every}`))} · ${esc(r.nextDate)}</span></span>
          <button type="button" class="icon-btn" data-delete-bill="${esc(r.id)}" aria-label="${Lh("bills.delete", { name: r.name })}">${icon("trash", 16)}</button></div>`)
      .join("") || `<div class="list-empty">${Lh("bills.empty")}</div>`}</div>
      <h3 class="section-title">${Lh("bills.new")}</h3>
      <div class="form-grid two">
        <label class="field">${Lh("bills.name")}<input name="name" required maxlength="60" placeholder="${Lh("bills.namePlaceholder")}"></label>
        <label class="field">${Lh("amount")}<input name="amount" required inputmode="decimal" placeholder="0.00"></label>
        <label class="field">${Lh("category")}<select class="input" name="account">${accountOptions(accounts, ["expense"])}</select></label>
        <label class="field">${Lh("paidWith")}<select class="input" name="funding">${accountOptions(accounts, HOLDERS, defaults[ctx.you.userId])}</select></label>
        <label class="field">${Lh("bills.everyLabel")}<select class="input" name="every">${["monthly", "weekly", "yearly"].map((e) => `<option value="${e}">${Lh(`bills.every.${e}`)}</option>`).join("")}</select></label>
        <label class="field">${Lh("bills.next")}<input type="date" name="nextDate" required value="${esc(today)}"></label>
      </div>`,
    onMount(d) {
      for (const button of $$("[data-delete-bill]", d)) {
        button.addEventListener("click", async () => {
          try {
            await tool(spaceId, "update_recurring", { recurringId: button.dataset.deleteBill, delete: true });
            d.close();
            undoable(ctx, L("deleted"), refresh);
            refresh();
          } catch (error) {
            toastError(error);
          }
        });
      }
    },
    async onSubmit(form) {
      const data = new FormData(form);
      await tool(spaceId, "add_recurring", { name: data.get("name"), amount: String(data.get("amount")).trim(), account: data.get("account"), fundingAccount: data.get("funding"), every: data.get("every"), nextDate: data.get("nextDate") });
      toast(L("bills.added"), { timeout: 2500 });
      refresh();
    },
  });
}

async function budgetSheet(ctx, current, refresh) {
  const { spaceId } = ctx;
  const { accounts } = await loadAccounts(spaceId);
  const top = accounts.filter((a) => a.type === "expense" && a.depth === 0 && !a.archived);
  const byId = new Map(current.map((b) => [b.categoryId, b.budget]));
  openSheet({
    title: L("budgets.edit"),
    submitLabel: L("save"),
    body: `<p class="small muted">${Lh("budgets.hint")}</p><div class="form-grid two">${top
      .map((a) => `<label class="field">${esc(a.name)}<input inputmode="decimal" data-budget="${esc(a.id)}" value="${esc(byId.get(a.id) ?? "")}" placeholder="—"></label>`)
      .join("")}</div>`,
    async onSubmit(form) {
      for (const input of $$("[data-budget]", form)) {
        const before = byId.get(input.dataset.budget) ?? "";
        const value = input.value.trim();
        if (value === before || (!value && !before)) continue;
        await tool(spaceId, "set_budget", { category: input.dataset.budget, amount: value || null });
      }
      toast(t("common.saved"), { timeout: 2500 });
      refresh();
    },
  });
}

// Reports --------------------------------------------------------------------------------

/** Paired monthly bars (income blue, spending orange) as one SVG; net drawn as a tick. */
function monthBars(monthly, base) {
  const W = 640;
  const H = 180;
  const pad = { l: 8, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...monthly.flatMap((m) => [num(m.income), num(m.expenses)]));
  const slot = (W - pad.l - pad.r) / monthly.length;
  const bw = Math.max(3, Math.min(14, slot / 3));
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const bars = monthly
    .map((m, i) => {
      const x = pad.l + slot * i + slot / 2;
      const inc = num(m.income);
      const out = num(m.expenses);
      return `<g><title>${esc(m.month)} · ${esc(L("income"))} ${esc(money(m.income, base))} · ${esc(L("kind.expense"))} ${esc(money(m.expenses, base))}</title>
        <rect x="${x - bw - 1}" y="${y(inc)}" width="${bw}" height="${Math.max(0, H - pad.b - y(inc))}" rx="2" class="lg-c-in"/>
        <rect x="${x + 1}" y="${y(out)}" width="${bw}" height="${Math.max(0, H - pad.b - y(out))}" rx="2" class="lg-c-out"/>
        <text x="${x}" y="${H - 6}" text-anchor="middle" class="lg-c-label">${Number(m.month.slice(5))}</text></g>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="lg-chart" role="img" aria-label="${Lh("monthlyChart")}"><line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" class="lg-c-axis"/>${bars}</svg>`;
}

function worthLine(monthly, base) {
  const points = monthly.filter((m) => m.netWorth !== null).map((m) => ({ month: m.month, v: num(m.netWorth) }));
  if (points.length < 2) return "";
  const W = 640;
  const H = 140;
  const pad = { l: 8, r: 8, t: 12, b: 22 };
  const lo = Math.min(...points.map((p) => p.v));
  const hi = Math.max(...points.map((p) => p.v));
  const span = hi - lo || Math.max(1, Math.abs(hi));
  const x = (i) => pad.l + ((W - pad.l - pad.r) * i) / (points.length - 1);
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / span);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  return `<svg viewBox="0 0 ${W} ${H}" class="lg-chart" role="img" aria-label="${Lh("worthChart", { from: money(String(Math.round(points[0].v)), base), to: money(String(Math.round(last.v)), base) })}">
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${H - pad.b}" y2="${H - pad.b}" class="lg-c-axis"/>
    <path d="${path}" class="lg-c-line"/>
    ${points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.v)}" r="${i === points.length - 1 ? 4 : 2.5}" class="lg-c-dot"><title>${esc(p.month)} · ${esc(money(String(Math.round(p.v)), base))}</title></circle>`).join("")}
    ${points.map((p, i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" class="lg-c-label">${Number(p.month.slice(5))}</text>`).join("")}
  </svg>`;
}

function renderReports(ctx) {
  const { spaceId, space, root } = ctx;
  const base = space.settings?.baseCurrency ?? "CNY";
  const today = spaceNow(space.timezone).slice(0, 10);
  const params = new URLSearchParams(location.search);
  const state = { period: params.get("period") ?? "month", month: params.get("month") ?? monthOf(today), tag: params.get("tag") ?? "", depth: 0 };
  root.innerHTML = `<div class="stack" style="max-width:860px">
    <div class="page-head"><div><h1>${Lh("view.reports")}</h1><p class="sub" id="lg-r-sub"></p></div>
      <div class="row"><button type="button" class="btn secondary sm" data-export="csv">${Lh("exportCsv")}</button><button type="button" class="btn secondary sm" data-export="beancount">Beancount</button></div></div>
    <div class="lg-filters">
      <div class="seg" role="radiogroup" aria-label="${Lh("period")}" id="lg-period">
        ${["month", "lastMonth", "year"].map((p) => `<button type="button" role="radio" data-value="${p}" aria-checked="${p === state.period}">${Lh(`period.${p}`)}</button>`).join("")}
      </div>
      <input class="input" id="lg-r-tag" placeholder="${Lh("tagFilter")}" value="${esc(state.tag)}" aria-label="${Lh("tagFilter")}">
    </div>
    <section class="card lg-facts" id="lg-r-totals"></section>
    <section class="card stack-sm"><div class="row spread"><h2 class="section-title">${Lh("byCategory")}</h2>
      <label class="small row"><input type="checkbox" id="lg-r-depth"> ${Lh("subcategories")}</label></div><div id="lg-r-cats"></div></section>
    <section class="card stack-sm" id="lg-r-budgets-card"><div class="row spread"><h2 class="section-title">${Lh("budgets")}</h2>
      ${atLeast(ctx.you.role, "admin") ? `<button type="button" class="link-btn" id="lg-r-edit-budgets">${Lh("budgets.edit")}</button>` : ""}</div><div id="lg-r-budgets"></div></section>
    <section class="card stack-sm"><div class="row spread"><h2 class="section-title">${Lh("monthly")}</h2>
      <span class="small row"><span class="lg-key in"></span>${Lh("income")} <span class="lg-key out"></span>${Lh("kind.expense")}</span></div><div id="lg-r-months"></div></section>
    <section class="card stack-sm" id="lg-r-worth-card"><div class="row spread"><h2 class="section-title">${Lh("netWorth")}</h2><span class="num" id="lg-r-worth"></span></div><div id="lg-r-worth-chart"></div></section>
  </div>`;
  const range = () => {
    if (state.period === "year") return { from: `${today.slice(0, 4)}-01-01`, to: today };
    if (state.period === "lastMonth") {
      const m = shiftMonth(today, -1);
      const [y, mm] = m.split("-").map(Number);
      return { from: firstOf(m), to: `${monthOf(m)}-${String(new Date(Date.UTC(y, mm, 0)).getUTCDate()).padStart(2, "0")}` };
    }
    return { from: firstOf(today), to: today };
  };
  const refresh = async () => {
    const r = await tool(spaceId, "report", { ...range(), depth: state.depth, months: 12, ...(state.tag ? { tag: state.tag } : {}) });
    $("#lg-r-sub").textContent = `${r.period.from} – ${r.period.to}`;
    $("#lg-r-totals").innerHTML = `<div><span class="label">${Lh("kind.expense")}</span><span class="value">${esc(money(r.totals.expenses, base))}</span></div>
      <div><span class="label">${Lh("income")}</span><span class="value in">${esc(money(r.totals.income, base))}</span></div>
      <div><span class="label">${Lh("net")}</span><span class="value">${esc(money(r.totals.net, base))}</span></div>`;
    // Bars, not a pie: many categories make slices impossible to compare. Past 8, the rest is "other".
    const top = r.expenses.slice(0, 8);
    const rest = r.expenses.slice(8);
    if (rest.length) top.push({ name: L("otherCategories", { n: rest.length }), amount: rest.reduce((n, c) => n + num(c.amount), 0).toFixed(2), share: Math.round(rest.reduce((n, c) => n + c.share, 0) * 10) / 10 });
    const max = Math.max(1, ...top.map((c) => num(c.amount)));
    $("#lg-r-cats").innerHTML = top.length
      ? `<div class="lg-bars wide">${top
          .map((c) => {
            const href = c.id ? `/spaces/${spaceId}/transactions?account=${encodeURIComponent(c.id)}&month=${r.period.from.slice(0, 7)}` : null;
            const inner = `<span>${esc(state.depth ? leaf(c.path ?? c.name) : c.name)}</span><span class="track"><span style="width:${Math.round((num(c.amount) / max) * 100)}%"></span></span><span class="num">${esc(money(c.amount, base))}</span><span class="num muted">${c.share}%</span>`;
            return href ? `<a class="lg-bar" href="${href}">${inner}</a>` : `<span class="lg-bar">${inner}</span>`;
          })
          .join("")}</div>`
      : `<p class="small muted">${Lh("nothingYet")}</p>`;
    $("#lg-r-months").innerHTML = monthBars(r.monthly, base);
    const { budgets } = await tool(spaceId, "get_budgets", { month: r.period.to.slice(0, 7) });
    currentBudgets = budgets;
    $("#lg-r-budgets").innerHTML = budgets.length ? budgetBars(budgets, base) : `<p class="small muted">${Lh("budgets.none")}</p>`;
    $("#lg-r-budgets-card").hidden = !budgets.length && !atLeast(ctx.you.role, "admin");
    const last = r.monthly[r.monthly.length - 1];
    $("#lg-r-worth-card").hidden = !last || last.netWorth === null;
    if (last?.netWorth !== null) {
      $("#lg-r-worth").textContent = money(last.netWorth, base);
      $("#lg-r-worth-chart").innerHTML = worthLine(r.monthly, base);
    }
  };
  choiceGroup($("#lg-period"), {
    attr: "aria-checked",
    onChange: (v) => {
      state.period = v;
      refresh().catch(toastError);
    },
  });
  $("#lg-r-tag").addEventListener("change", (e) => {
    state.tag = e.target.value.trim().replace(/^#/, "");
    refresh().catch(toastError);
  });
  let currentBudgets = [];
  for (const button of $$("[data-export]", root)) {
    button.addEventListener("click", async () => {
      try {
        const file = await tool(spaceId, "export_ledger", { format: button.dataset.export, ...range() });
        const link = document.createElement("a");
        const href = URL.createObjectURL(new Blob([file.content], { type: `${file.mimeType};charset=utf-8` }));
        link.href = href;
        link.download = file.filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(href), 10_000);
        toast(L("exported", { n: file.transactions }), { timeout: 3000 });
      } catch (error) {
        toastError(error);
      }
    });
  }
  $("#lg-r-edit-budgets")?.addEventListener("click", () => budgetSheet(ctx, currentBudgets, () => refresh()).catch(toastError));
  $("#lg-r-depth").addEventListener("change", (e) => {
    state.depth = e.target.checked ? 1 : 0;
    refresh().catch(toastError);
  });
  return { refresh };
}

// Settings & spaces list --------------------------------------------------------------------

export function settingsSection(ctx) {
  const { spaceId, space, you } = ctx;
  if (!atLeast(you.role, "member")) return "";
  const s = space.settings ?? {};
  const isAdmin = atLeast(you.role, "admin");
  return {
    html: `<h2 class="group-title">${Lh("settings.title")}</h2>
      <section class="card flush">
        <div class="setting-row"><span class="text"><span class="title">${Lh("settings.defaultAccount")}</span><span class="meta">${Lh("settings.defaultAccountHint")}</span></span>
          <select class="input sm" id="lg-default"><option value="">—</option></select></div>
        <div class="setting-row"><span class="text"><span class="title">${Lh("settings.baseCurrency")}</span><span class="meta">${Lh("settings.baseCurrencyHint")}</span></span><span>${esc(s.baseCurrency ?? "CNY")}</span></div>
        ${
          isAdmin
            ? `<div class="setting-row"><span class="text"><span class="title">${Lh("settings.daily")}</span><span class="meta">${Lh("settings.dailyHint", { time: s.dailySummaryTime ?? "21:00" })}</span></span>
                <button type="button" class="switch" role="switch" id="lg-daily" aria-checked="${s.dailySummary !== false}" aria-label="${Lh("settings.daily")}"></button></div>
              <div class="setting-row"><span class="text"><span class="title">${Lh("settings.notifyMin")}</span><span class="meta">${Lh("settings.notifyMinHint")}</span></span>
                <input class="input sm" id="lg-notify-min" inputmode="decimal" style="width:110px" value="${esc(s.notifyMinAmount ?? "")}" placeholder="${Lh("settings.off")}"></div>`
            : ""
        }
      </section>`,
    async wire(root) {
      const save = async (input, apply) => {
        try {
          const { settings } = await tool(spaceId, "set_ledger_settings", input);
          space.settings = settings;
          apply?.();
          toast(t("common.saved"), { timeout: 2500 });
        } catch (error) {
          toastError(error);
        }
      };
      const select = $("#lg-default", root);
      const { accounts } = await loadAccounts(spaceId);
      select.insertAdjacentHTML("beforeend", accountOptions(accounts, HOLDERS, s.defaultAccounts?.[you.userId]));
      select.addEventListener("change", () => save({ defaultAccount: select.value || null }));
      const daily = $("#lg-daily", root);
      daily?.addEventListener("click", () => {
        const next = daily.getAttribute("aria-checked") !== "true";
        daily.setAttribute("aria-checked", String(next));
        save({ dailySummary: next });
      });
      const min = $("#lg-notify-min", root);
      min?.addEventListener("change", () => save({ notifyMinAmount: min.value.trim() || null }));
    },
  };
}

export const views = { home: renderHome, transactions: renderTransactions, accounts: renderAccounts, reports: renderReports };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId, timeZone) {
  const b = await tool(spaceId, "get_balances", { asOf: spaceNow(timeZone).slice(0, 10) });
  return [
    { label: L("monthSpentShort"), value: money(b.totals.expenses, b.baseCurrency) },
    { label: L("netWorth"), value: round(b.totals.netWorth, b.baseCurrency) },
  ];
}
