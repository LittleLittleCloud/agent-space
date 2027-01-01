// Feeding space type: the space's home (status, quick log, today, recent entries), the trends view,
// and the log sheets. Loaded by public/space.js; strings come from src/spaces/feeding/ui-messages.ts.
import {
  $, $$, DAY, LOCALE, MINUTE, ago, choiceGroup, clock, confirmDialog, dateOf, dayLabel, duration, esc, icon, localMs, openSheet, shortDate, spaceNow, t, th,
  toLocalInput, toast, toastError, tool,
} from "../lib.js";
import { renderAlbum } from "./feeding-album.js";

const f = (key, vars) => t(`types.feeding.${key}`, vars);
/** f() with a singular key for n = 1 ("1 day old", not "1 days old"). */
const fn = (one, other, n) => f(n === 1 ? one : other, { n });
const fh = (key, vars) => th(`types.feeding.${key}`, vars);
const RANK = { viewer: 0, member: 1, admin: 2, owner: 3 };
const local = (ms) => toLocalInput(ms).replace("T", " ");
const num = (value) => (value === null || value === undefined ? null : Number.parseFloat(String(value)));
const splitUnit = (value) => {
  const text = String(value ?? "");
  const i = text.indexOf(" ");
  return i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
};

function ensureStyles() {
  if ($("link[data-feeding-css]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/types/feeding.css";
  link.dataset.feedingCss = "";
  document.head.append(link);
}

function babyLine(space) {
  const s = space.settings ?? {};
  const parts = [];
  if (s.babyName) parts.push(s.babyName);
  if (s.birthDate) {
    const days = Math.round((localMs(`${dateOf(spaceNow(space.timezone))} 00:00`) - localMs(`${s.birthDate} 00:00`)) / DAY);
    if (days >= 0) parts.push(fn("ageDay", "ageDays", days));
  }
  return parts.join(" · ");
}

export function setup(ctx) {
  ensureStyles();
  ctx.setSubtitle(babyLine(ctx.space));
}

// Entry presentation ---------------------------------------------------------------

const isBreast = (e) => e.kind === "feed" && (e.method === "breast_left" || e.method === "breast_right");
const side = (method) => f(method === "breast_left" ? "sideL" : "sideR");

function dot(e, cls = "") {
  if (isBreast(e)) return `<span class="dot k-feed ${cls}" aria-hidden="true">${esc(side(e.method))}</span>`;
  const map = { feed: ["k-feed", e.method === "solid" ? "spoon" : "bottle"], diaper: ["k-diaper", "diaper"], sleep: ["k-sleep", "moon"], weight: ["k-weight", "scale"], height: ["k-height", "ruler"], head: ["k-head", "head"], jaundice: ["k-jaundice", "sun"], bath: ["k-bath", "bath"], outdoor: ["k-outdoor", "tree"] };
  const [k, name] = map[e.kind] ?? ["", "plus"];
  return `<span class="dot ${k} ${cls}" aria-hidden="true">${icon(name, 18)}</span>`;
}

function diaperText(e) {
  const amount = (a) => (a ? f("amountIn", { amount: f(`amount.${a}`) }) : "");
  if (e.diaper === "wet") return f("diaper.wet") + amount(e.wetAmount);
  if (e.diaper === "dirty") return f("diaper.dirty") + amount(e.dirtyAmount);
  return `${f("diaper.wet")}${amount(e.wetAmount)} + ${f("diaper.dirty")}${amount(e.dirtyAmount)}`;
}

function title(e) {
  const minutesBetween = (a, b) => (localMs(b) - localMs(a)) / MINUTE;
  switch (e.kind) {
    case "feed": {
      const took = e.endedAt ? ` · ${duration(minutesBetween(e.occurredAt, e.endedAt))}` : "";
      if (isBreast(e)) return f("nurseTitle", { side: side(e.method) }) + took;
      if (e.method === "solid") return f("solidTitle") + took;
      return f(e.method === "bottle_formula" ? "formulaTitle" : "breastMilkTitle", { amount: e.amount ?? "" }).trim() + took;
    }
    case "diaper":
      return f("diaperTitle", { what: diaperText(e) });
    case "sleep":
      return e.endedAt ? f("sleptTitle", { d: duration(minutesBetween(e.occurredAt, e.endedAt)) }) : f("sleepingTitle");
    case "weight":
      return f("weightTitle", { value: e.weight });
    case "height":
      return f("heightTitle", { value: e.length });
    case "head":
      return f("headTitle", { value: e.headCircumference });
    case "jaundice":
      return f("jaundiceTitle", { value: e.bilirubin, method: f(`bilirubin.${e.bilirubinMethod ?? "transcutaneous"}`) });
    case "bath":
      return e.endedAt ? f("bathTitleFor", { d: duration(minutesBetween(e.occurredAt, e.endedAt)) }) : f("bathTitle");
    case "outdoor":
      return f("outdoorTitle", { d: duration(e.endedAt ? minutesBetween(e.occurredAt, e.endedAt) : 0) });
    default:
      return e.kind;
  }
}
const meta = (e) => f("recordedBy", { who: e.recordedBy ?? "—", via: e.recordedVia });

/** The number in a value the tools return ("120 ml", "3.2 kg", "7 lb 3.5 oz" → 7.22). */
function numberIn(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  const lb = text.match(/([\d.]+)\s*lb(?:\s*([\d.]+)\s*oz)?/);
  if (lb) return Math.round((Number(lb[1]) + Number(lb[2] ?? 0) / 16) * 100) / 100;
  const n = parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

// Time choice used by every sheet ---------------------------------------------------

function whenField(tz, label = fh("when")) {
  const now = spaceNow(tz).replace(" ", "T");
  return `<div class="stack-sm"><span class="field-label">${label}</span>
    <div class="choices" style="--n:4" data-group="when">
      <button type="button" class="choice-btn" data-value="0" aria-pressed="true">${fh("now")}</button>
      <button type="button" class="choice-btn" data-value="15" aria-pressed="false">${fh("minAgo", { n: 15 })}</button>
      <button type="button" class="choice-btn" data-value="30" aria-pressed="false">${fh("minAgo", { n: 30 })}</button>
      <button type="button" class="choice-btn" data-value="custom" aria-pressed="false">${fh("pickTime")}</button>
    </div>
    <input type="datetime-local" class="input" name="customAt" value="${now}" max="${now}" aria-label="${fh("pickTime")}" hidden />
  </div>`;
}
function wireWhen(form, tz) {
  const input = form.elements.customAt;
  const get = choiceGroup($('[data-group="when"]', form), { onChange: (v) => (input.hidden = v !== "custom") });
  return () => {
    const v = get();
    if (v === "custom") return input.value || undefined;
    if (!v || v === "0") return undefined;
    return toLocalInput(localMs(spaceNow(tz)) - Number(v) * MINUTE);
  };
}

// Home ---------------------------------------------------------------------------------

function renderHome(ctx) {
  const { spaceId, space, you, root } = ctx;
  const tz = space.timezone;
  const settings = space.settings ?? {};
  const unit = settings.volumeUnit ?? "ml";
  const canWrite = RANK[you.role] >= RANK.member;
  let state = null;

  const hour = Number(spaceNow(tz).slice(11, 13));
  const greeting = f(hour < 5 ? "greet.night" : hour < 11 ? "greet.morning" : hour < 18 ? "greet.afternoon" : "greet.evening", { name: you.displayName });
  const tile = (action, dotHtml, label, extra = "") =>
    `<button type="button" class="tile" data-quick="${action}" ${extra}>${dotHtml}<span data-label>${label}</span></button>`;

  root.innerHTML = `<div class="stack feed-home">
    <div class="page-head desktop-only">
      <div><h1>${esc(greeting)}</h1><p class="sub">${esc([babyLine(space), new Date().toLocaleDateString(LOCALE, { timeZone: tz, month: "long", day: "numeric", weekday: "short" })].filter(Boolean).join(" · "))}</p></div>
    </div>
    <div class="feed-top">
      <section class="card status-card" id="f-status" aria-live="polite"><div class="skeleton" style="height:150px"></div></section>
      <div class="feed-side">
        <section class="sleep-card" id="f-sleep"></section>
        <section class="card mini-card" id="f-diaper"></section>
        <section class="card mini-card" id="f-bath" hidden></section>
      </div>
    </div>
    ${
      canWrite
        ? `<section class="stack-sm">
            <h2 class="section-title">${fh("logTitle")}</h2>
            <div class="quick-grid">
              ${tile("nurse-left", `<span class="dot k-feed" aria-hidden="true">${fh("sideL")}</span>`, fh("nurseLeft"))}
              ${tile("nurse-right", `<span class="dot k-feed" aria-hidden="true">${fh("sideR")}</span>`, fh("nurseRight"))}
              ${tile("bottle", `<span class="dot k-feed" aria-hidden="true">${icon("bottle", 18)}</span>`, fh("bottle"))}
              ${tile("diaper", `<span class="dot k-diaper" aria-hidden="true">${icon("diaper", 18)}</span>`, fh("diaper"))}
              ${tile("sleep", `<span class="dot k-sleep" aria-hidden="true">${icon("moon", 18)}</span>`, fh("fellAsleep"))}
              ${tile("more", `<span class="dot" aria-hidden="true">${icon("plus", 18)}</span>`, fh("more"))}
            </div>
          </section>`
        : ""
    }
    <section class="card stack-sm" id="f-agenda" hidden></section>
    <section class="card stack-sm" id="f-photos" hidden></section>
    <div class="cols">
      <section class="card main" id="f-today"></section>
      <section class="card flush side" id="f-recent"></section>
    </div>
  </div>`;

  // Writes -----------------------------------------------------------------------------
  const undo = async () => {
    try {
      await tool(spaceId, "undo_last");
      toast(t("common.undone"), { timeout: 2500 });
      refresh();
    } catch (error) {
      toastError(error);
    }
  };
  const write = async (name, input, message) => {
    await tool(spaceId, name, input);
    toast(message, { action: t("common.undo"), onAction: undo });
    refresh();
  };
  const quick = (name, input, message) => write(name, input, message).catch(toastError);

  // Edit a recent entry: the same fields it was logged with, filled in, and only what changed is sent.
  const editSheet = (e) => {
    const units = {
      volume: unit,
      weight: settings.weightUnit ?? "g",
      length: settings.lengthUnit ?? "cm",
      bilirubin: settings.bilirubinUnit ?? "mg/dL",
    };
    const bilirubinLabel = units.bilirubin === "umol/L" ? "μmol/L" : "mg/dL";
    const input = (v) => (v ? String(v).replace(" ", "T") : "");
    const now = spaceNow(tz).replace(" ", "T");
    const hasEnd = e.kind === "sleep" || e.kind === "bath" || e.kind === "outdoor";
    const seg = (group, options, current) =>
      `<div class="choices" style="--n:${options.length}" data-group="${group}">${options
        .map(([value, label]) => `<button type="button" class="choice-btn" data-value="${value}" aria-pressed="${value === current}">${esc(label)}</button>`)
        .join("")}</div>`;
    const field = (label, html) => `<div class="stack-sm"><span class="field-label">${label}</span>${html}</div>`;
    const numberField = (label, value) =>
      `<label class="field">${label}<input name="value" type="number" inputmode="decimal" min="0" step="any" value="${value ?? ""}" /></label>`;
    let fields = "";
    if (e.kind === "feed") {
      fields += field(
        fh("feedKind"),
        seg(
          "method",
          [
            ["breast_left", f("nurseLeft")],
            ["breast_right", f("nurseRight")],
            ["bottle_formula", f("formula")],
            ["bottle_breastmilk", f("breastMilk")],
            ["solid", f("solidTitle")],
          ],
          e.method,
        ),
      );
      fields += `<label class="field" data-amount>${fh("amount")} (${esc(units.volume)})<input name="amount" type="number" inputmode="decimal" min="0" step="any" value="${numberIn(e.amount) ?? ""}" /></label>`;
      fields += `<label class="field">${fh("feedDurationMin")}<input name="duration" type="number" inputmode="numeric" min="1" max="240" step="1" value="${e.durationMin ?? ""}" /></label>`;
    } else if (e.kind === "diaper") {
      fields += field(fh("diaperKind"), seg("diaper", ["wet", "dirty", "both"].map((k) => [k, f(`diaper.${k}`)]), e.diaper));
      fields += field(fh("diaperAmount"), seg("amount", ["small", "normal", "large"].map((k) => [k, f(`amount.${k}`)]), e.wetAmount ?? e.dirtyAmount));
    } else if (e.kind === "weight") {
      fields += numberField(fh("weightValue", { unit: units.weight }), numberIn(e.weight));
    } else if (e.kind === "height") {
      fields += numberField(fh("heightValue", { unit: units.length }), numberIn(e.length));
    } else if (e.kind === "head") {
      fields += numberField(fh("headValue", { unit: units.length }), numberIn(e.headCircumference));
    } else if (e.kind === "jaundice") {
      fields += field(fh("bilirubinMethod"), seg("bmethod", ["transcutaneous", "serum"].map((k) => [k, f(`bilirubin.${k}`)]), e.bilirubinMethod ?? "transcutaneous"));
      fields += numberField(fh("bilirubinValue", { unit: bilirubinLabel }), numberIn(e.bilirubin));
    }
    const startLabel = e.kind === "sleep" ? fh("fellAsleepWhen") : hasEnd ? fh("startTime") : fh("when");
    fields += `<label class="field">${startLabel}<input class="input" type="datetime-local" name="start" value="${input(e.occurredAt)}" max="${now}" required /></label>`;
    if (hasEnd) {
      fields += `<label class="field">${e.kind === "sleep" ? fh("wokeUpWhen") : fh("endTime")}<input class="input" type="datetime-local" name="end" value="${input(e.endedAt)}" max="${now}" ${e.kind === "outdoor" ? "required" : ""} /></label>`;
      if (e.kind === "sleep" && !e.endedAt) fields += `<p class="small muted">${fh("stillAsleepHint")}</p>`;
    }
    fields += `<label class="field">${fh("note")}<input class="input" name="note" type="text" maxlength="500" value="${esc(e.note ?? "")}" /></label>`;

    openSheet({
      title: f("editTitle", { what: title(e) }),
      submitLabel: f("saveEdit"),
      body: fields,
      onMount: (dialog, form) => {
        const group = (name) => {
          const root = $(`[data-group="${name}"]`, form);
          return root ? choiceGroup(root, name === "method" ? { onChange: (m) => syncAmount(m) } : {}) : () => null;
        };
        const amountField = $("[data-amount]", form);
        const syncAmount = (m) => amountField && (amountField.hidden = m === "breast_left" || m === "breast_right");
        const getMethod = group("method");
        const getDiaper = group("diaper");
        const getAmount = group("amount");
        const getBmethod = group("bmethod");
        syncAmount(e.method);
        form.submitHandler = async () => {
          const els = form.elements;
          const patch = {};
          const start = els.start.value;
          if (!start) throw new Error(f("startRequired"));
          if (start !== input(e.occurredAt)) patch.occurredAt = start;
          if (els.end) {
            const end = els.end.value;
            if (end && end !== input(e.endedAt)) patch.endedAt = end;
            if (!end && e.endedAt && e.kind !== "outdoor") patch.endedAt = null;
            if (end && end <= start) throw new Error(f("endBeforeStart"));
          }
          const note = els.note.value.trim();
          if (note !== (e.note ?? "")) patch.note = note || null;
          if (e.kind === "feed") {
            const m = getMethod();
            if (m && m !== e.method) patch.method = m;
            const breast = m === "breast_left" || m === "breast_right";
            const raw = els.amount.value.trim();
            const amount = breast || raw === "" ? null : Number(raw);
            if (amount !== null && !(amount > 0)) throw new Error(f("amountRequired"));
            if (amount !== numberIn(e.amount)) {
              patch.amount = amount;
              if (amount !== null) patch.unit = units.volume;
            }
            const minutes = els.duration.value.trim() === "" ? null : Number(els.duration.value);
            if (minutes !== (e.durationMin ?? null)) patch.durationMin = minutes;
          } else if (e.kind === "diaper") {
            const kind = getDiaper();
            const amount = getAmount();
            if (kind !== e.diaper) patch.diaper = kind;
            const wet = kind === "dirty" ? null : amount;
            const dirty = kind === "wet" ? null : amount;
            if (wet !== (e.wetAmount ?? null)) patch.wetAmount = wet;
            if (dirty !== (e.dirtyAmount ?? null)) patch.dirtyAmount = dirty;
          } else if (e.kind === "weight" || e.kind === "height" || e.kind === "head" || e.kind === "jaundice") {
            const value = Number(els.value.value);
            if (!(value > 0)) throw new Error(f("valueRequired"));
            const before = numberIn({ weight: e.weight, height: e.length, head: e.headCircumference, jaundice: e.bilirubin }[e.kind]);
            if (value !== before) {
              if (e.kind === "weight") Object.assign(patch, { weight: value, weightUnit: units.weight });
              if (e.kind === "height") Object.assign(patch, { length: value, lengthUnit: units.length });
              if (e.kind === "head") Object.assign(patch, { headCircumference: value, lengthUnit: units.length });
              if (e.kind === "jaundice") Object.assign(patch, { bilirubin: value, bilirubinUnit: units.bilirubin });
            }
            if (e.kind === "jaundice" && getBmethod() !== (e.bilirubinMethod ?? "transcutaneous")) patch.bilirubinMethod = getBmethod();
          }
          if (!Object.keys(patch).length) return;
          await write("update_event", { eventId: e.id, ...patch }, f("edited"));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });
  };
  // Fell asleep / woke up: now by default, or a moment ago, or any time picked (a wake-up after the sleep began).
  const sleepSheet = () => {
    const open = state?.s.sleep.sleepingNow ?? null;
    const waking = Boolean(open);
    openSheet({
      title: f(waking ? "wokeUp" : "fellAsleep"),
      submitLabel: f("save"),
      body: `${waking ? `<p class="small muted">${fh("asleepAt", { time: clock(open.since) })}</p>` : ""}${whenField(tz, fh(waking ? "wokeUpWhen" : "fellAsleepWhen"))}`,
      onMount: (dialog, form) => {
        const getWhen = wireWhen(form, tz);
        const sinceMs = waking ? localMs(open.since) : null;
        if (waking) {
          form.elements.customAt.min = toLocalInput(sinceMs + MINUTE);
          const nowMs = localMs(spaceNow(tz));
          for (const b of $$('[data-group="when"] [data-value]', form)) {
            const minutes = Number(b.dataset.value);
            if (minutes > 0 && nowMs - minutes * MINUTE <= sinceMs) b.disabled = true;
          }
        }
        form.submitHandler = async () => {
          const at = getWhen();
          if (waking && at && localMs(at) <= sinceMs) throw new Error(f("wakeBeforeSleep", { time: clock(open.since) }));
          const message = at ? f(waking ? "loggedWokeAt" : "loggedAsleepAt", { time: clock(at.replace("T", " ")) }) : f(waking ? "loggedWoke" : "loggedAsleep");
          await write("log_sleep", { action: waking ? "end" : "start", ...(at ? { at } : {}) }, message);
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });
  };

  const bottleSheet = () => {
    const lastBottle = state?.events.find((e) => e.kind === "feed" && e.method?.startsWith("bottle") && e.amount);
    const presets = unit === "oz" ? [2, 3, 4, 5] : [60, 90, 120, 150];
    const step = unit === "oz" ? 0.5 : 10;
    const initial = num(lastBottle?.amount) ?? presets[1];
    const method = lastBottle?.method ?? "bottle_formula";
    openSheet({
      title: f("bottle"),
      submitLabel: f("save"),
      body: `<div class="seg block" role="radiogroup" aria-label="${fh("milkKind")}" data-group="method">
          <button type="button" role="radio" data-value="bottle_formula" aria-checked="${method === "bottle_formula"}">${fh("formula")}</button>
          <button type="button" role="radio" data-value="bottle_breastmilk" aria-checked="${method === "bottle_breastmilk"}">${fh("breastMilk")}</button>
        </div>
        <div class="stack-sm">
          <div class="stepper">
            <button type="button" class="round" data-step="-1" aria-label="${fh("less", { n: step, unit })}">−</button>
            <label class="value"><input name="amount" type="number" inputmode="decimal" min="0" step="any" value="${initial}" aria-label="${fh("amount")}" /><span class="unit">${esc(unit)}</span></label>
            <button type="button" class="round" data-step="1" aria-label="${fh("more_", { n: step, unit })}">+</button>
          </div>
          <div class="choices" style="--n:4" data-group="preset">${presets
            .map((p) => `<button type="button" class="choice-btn" data-value="${p}" aria-pressed="${p === initial}">${p} ${esc(unit)}</button>`)
            .join("")}</div>
          ${lastBottle ? `<p class="small muted" style="text-align:center">${fh("lastBottle", { amount: lastBottle.amount, time: clock(lastBottle.occurredAt) })}</p>` : ""}
        </div>
        <div class="stack-sm"><span class="field-label">${fh("feedDuration")}</span>
          <div class="choices" style="--n:4" data-group="duration">${[10, 15, 20, 30]
            .map((n) => `<button type="button" class="choice-btn" data-value="${n}" aria-pressed="false">${fh("minutesN", { n })}</button>`)
            .join("")}</div></div>
        ${whenField(tz)}`,
      onMount: (dialog, form) => {
        const amount = form.elements.amount;
        const getMethod = choiceGroup($('[data-group="method"]', form), { attr: "aria-checked" });
        const presetButtons = $$('[data-group="preset"] [data-value]', form);
        const syncPresets = () => presetButtons.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.value) === Number(amount.value))));
        presetButtons.forEach((b) => b.addEventListener("click", () => ((amount.value = b.dataset.value), syncPresets())));
        $$("[data-step]", form).forEach((b) =>
          b.addEventListener("click", () => {
            amount.value = String(Math.max(0, Math.round((Number(amount.value || 0) + Number(b.dataset.step) * step) * 10) / 10));
            syncPresets();
          }),
        );
        amount.addEventListener("input", syncPresets);
        const getDuration = choiceGroup($('[data-group="duration"]', form));
        const getWhen = wireWhen(form, tz);
        form.submitHandler = async () => {
          const value = Number(amount.value);
          if (!(value > 0)) throw new Error(f("amountRequired"));
          const m = getMethod();
          const minutes = getDuration();
          await write("log_feed", { method: m, amount: value, occurredAt: getWhen(), ...(minutes ? { durationMin: Number(minutes) } : {}) }, f("loggedBottle", { what: f(m === "bottle_formula" ? "formula" : "breastMilk"), amount: `${value} ${unit}` }));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });
  };

  const diaperSheet = () =>
    openSheet({
      title: f("diaper"),
      submitLabel: f("save"),
      body: `<div class="stack-sm"><span class="field-label">${fh("diaperKind")}</span>
          <div class="choices" style="--n:3" data-group="kind">
            <button type="button" class="choice-btn" data-value="wet" aria-pressed="true">${fh("diaper.wet")}</button>
            <button type="button" class="choice-btn" data-value="dirty" aria-pressed="false">${fh("diaper.dirty")}</button>
            <button type="button" class="choice-btn" data-value="both" aria-pressed="false">${fh("diaper.both")}</button>
          </div></div>
        <div class="stack-sm"><span class="field-label">${fh("diaperAmount")}</span>
          <div class="choices" style="--n:3" data-group="amount">
            <button type="button" class="choice-btn" data-value="small" aria-pressed="false">${fh("amount.small")}</button>
            <button type="button" class="choice-btn" data-value="normal" aria-pressed="false">${fh("amount.normal")}</button>
            <button type="button" class="choice-btn" data-value="large" aria-pressed="false">${fh("amount.large")}</button>
          </div></div>
        ${whenField(tz)}`,
      onMount: (dialog, form) => {
        const getKind = choiceGroup($('[data-group="kind"]', form));
        const getAmount = choiceGroup($('[data-group="amount"]', form));
        const getWhen = wireWhen(form, tz);
        form.submitHandler = async () => {
          const diaper = getKind();
          const amount = getAmount() ?? undefined;
          const input = { diaper, occurredAt: getWhen() };
          if (amount && diaper !== "dirty") input.wetAmount = amount;
          if (amount && diaper !== "wet") input.dirtyAmount = amount;
          await write("log_diaper", input, f("loggedDiaper", { what: f(`diaper.${diaper}`) }));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });

  const measureSheet = (kind) => {
    const isJaundice = kind === "jaundice";
    const unitLabel = {
      weight: settings.weightUnit ?? "g",
      height: settings.lengthUnit ?? "cm",
      head: settings.lengthUnit ?? "cm",
      jaundice: settings.bilirubinUnit === "umol/L" ? "μmol/L" : "mg/dL",
    }[kind];
    openSheet({
      title: f(kind),
      submitLabel: f("save"),
      body: `${
        !isJaundice
          ? ""
          : `<div class="seg block" role="radiogroup" aria-label="${fh("bilirubinMethod")}" data-group="method">
              <button type="button" role="radio" data-value="transcutaneous" aria-checked="true">${fh("bilirubin.transcutaneous")}</button>
              <button type="button" role="radio" data-value="serum" aria-checked="false">${fh("bilirubin.serum")}</button></div>`
      }
        <label class="field">${fh({ weight: "weightValue", height: "heightValue", head: "headValue", jaundice: "bilirubinValue" }[kind], { unit: unitLabel })}
          <input name="value" type="number" inputmode="decimal" min="0" step="any" required /></label>
        ${whenField(tz)}`,
      onMount: (dialog, form) => {
        const getMethod = isJaundice ? choiceGroup($('[data-group="method"]', form), { attr: "aria-checked" }) : null;
        const getWhen = wireWhen(form, tz);
        setTimeout(() => form.elements.value.focus(), 50);
        form.submitHandler = async () => {
          const value = Number(form.elements.value.value);
          if (!(value > 0)) throw new Error(f("valueRequired"));
          if (kind === "weight") await write("log_weight", { weight: value, occurredAt: getWhen() }, f("loggedWeight", { value: `${value} ${unitLabel}` }));
          else if (kind === "height") await write("log_height", { height: value, occurredAt: getWhen() }, f("loggedHeight", { value: `${value} ${unitLabel}` }));
          else if (kind === "head") await write("log_head", { headCircumference: value, occurredAt: getWhen() }, f("loggedHead", { value: `${value} ${unitLabel}` }));
          else await write("log_jaundice", { value, method: getMethod(), occurredAt: getWhen() }, f("loggedJaundice", { value: `${value} ${unitLabel}` }));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });
  };

  const bathSheet = () =>
    openSheet({
      title: f("bath"),
      submitLabel: f("save"),
      body: `<div class="stack-sm"><span class="field-label">${fh("bathDuration")}</span>
          <div class="choices" style="--n:4" data-group="duration">${[5, 10, 15, 20]
            .map((n) => `<button type="button" class="choice-btn" data-value="${n}" aria-pressed="false">${fh("minutesN", { n })}</button>`)
            .join("")}</div></div>
        ${whenField(tz)}`,
      onMount: (dialog, form) => {
        const getDuration = choiceGroup($('[data-group="duration"]', form));
        const getWhen = wireWhen(form, tz);
        form.submitHandler = async () => {
          const minutes = getDuration();
          const input = { occurredAt: getWhen() };
          if (minutes) input.durationMin = Number(minutes);
          await write("log_bath", input, f("loggedBath"));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });

  const outdoorSheet = () =>
    openSheet({
      title: f("outdoor"),
      submitLabel: f("save"),
      body: `<div class="stack-sm"><span class="field-label">${fh("outdoorDuration")}</span>
          <div class="choices" style="--n:4" data-group="duration">${[15, 30, 60, 90]
            .map((n) => `<button type="button" class="choice-btn" data-value="${n}" aria-pressed="false">${esc(duration(n))}</button>`)
            .join("")}</div></div>
        ${whenField(tz, fh("outdoorBack"))}`,
      onMount: (dialog, form) => {
        const getDuration = choiceGroup($('[data-group="duration"]', form));
        const getWhen = wireWhen(form, tz);
        form.submitHandler = async () => {
          const minutes = Number(getDuration());
          if (!minutes) throw new Error(f("outdoorPickDuration"));
          // Logged after coming back: the time picked is the end, the outing started `minutes` before.
          const back = localMs(getWhen() ?? spaceNow(tz));
          await write("log_outdoor", { durationMin: minutes, occurredAt: toLocalInput(back - minutes * MINUTE) }, f("loggedOutdoor", { d: duration(minutes) }));
        };
      },
      onSubmit: (form) => form.submitHandler(),
    });

  const moreSheet = () => {
    const option = (action, dotHtml, label) => `<button type="button" class="list-row" data-more="${action}" style="border-radius:12px">${dotHtml}<span class="text"><span class="title">${label}</span></span>${icon("chevronRight", 18)}</button>`;
    openSheet({
      title: f("more"),
      body: `<div class="list">
        ${option("weight", `<span class="dot k-weight">${icon("scale", 18)}</span>`, fh("weight"))}
        ${option("height", `<span class="dot k-height">${icon("ruler", 18)}</span>`, fh("height"))}
        ${option("head", `<span class="dot k-head">${icon("head", 18)}</span>`, fh("head"))}
        ${option("jaundice", `<span class="dot k-jaundice">${icon("sun", 18)}</span>`, fh("jaundice"))}
        ${option("bath", `<span class="dot k-bath">${icon("bath", 18)}</span>`, fh("bath"))}
        ${option("outdoor", `<span class="dot k-outdoor">${icon("tree", 18)}</span>`, fh("outdoor"))}
        ${option("solid", `<span class="dot k-feed">${icon("spoon", 18)}</span>`, fh("solidTitle"))}
        ${option("undo", `<span class="dot">${icon("undo", 18)}</span>`, fh("undoLast"))}
      </div>`,
      onMount: (dialog) =>
        $$("[data-more]", dialog).forEach((b) =>
          b.addEventListener("click", () => {
            dialog.close();
            const action = b.dataset.more;
            if (["weight", "height", "head", "jaundice"].includes(action)) measureSheet(action);
            else if (action === "bath") bathSheet();
            else if (action === "outdoor") outdoorSheet();
            else if (action === "solid") quick("log_feed", { method: "solid" }, f("loggedSolid"));
            else undo();
          }),
        ),
    });
  };

  if (canWrite) {
    root.addEventListener("click", (event) => {
      const action = event.target.closest("[data-quick]")?.dataset.quick;
      if (action === "nurse-left") quick("log_feed", { method: "breast_left" }, f("loggedNurse", { side: f("sideL") }));
      else if (action === "nurse-right") quick("log_feed", { method: "breast_right" }, f("loggedNurse", { side: f("sideR") }));
      else if (action === "bottle") bottleSheet();
      else if (action === "diaper") diaperSheet();
      else if (action === "sleep") sleepSheet();
      else if (action === "more") moreSheet();
    });
  }
  root.addEventListener("click", (event) => {
    const id = event.target.closest("[data-edit]")?.dataset.edit;
    if (!id) return;
    event.target.closest("details")?.removeAttribute("open");
    const entry = state?.events.find((e) => e.id === id);
    if (entry) editSheet(entry);
  });
  root.addEventListener("click", async (event) => {
    const id = event.target.closest("[data-delete]")?.dataset.delete;
    if (!id) return;
    event.target.closest("details")?.removeAttribute("open");
    if (!(await confirmDialog({ title: f("deleteConfirm"), confirmLabel: t("common.delete"), danger: true }))) return;
    quick("delete_event", { eventId: id }, f("deleted"));
  });

  // Rendering ------------------------------------------------------------------------------
  function renderStatus() {
    const { s, events, nowMs } = state;
    const el = $("#f-status");
    if (!s.lastFeed) {
      el.innerHTML = `<span class="muted">${fh("sinceFeed")}</span><p class="status-empty">${fh("noFeedYet")}</p><p class="small muted">${fh("noFeedHint")}</p>`;
      return;
    }
    const elapsed = s.lastFeed.minutesAgo;
    const feeds = events.filter((e) => e.kind === "feed");
    const lastEvent = feeds[0] && feeds[0].occurredAt === s.lastFeed.at ? feeds[0] : null;
    // Typical gap over the last 24 h; gaps under 30 min are one session (e.g. both sides).
    const times = feeds.filter((e) => e.ms >= nowMs - DAY).map((e) => e.ms).sort((a, b) => a - b);
    const gaps = times.slice(1).map((ms, i) => (ms - times[i]) / MINUTE).filter((g) => g >= 30);
    const avg = gaps.length >= 2 ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
    const h = Math.floor(elapsed / 60);
    const m = elapsed % 60;
    const lastBreast = events.find(isBreast);
    const expected = avg ? clock(local(localMs(s.lastFeed.at) + avg * MINUTE)) : null;
    el.innerHTML = `
      <div class="spread"><span class="muted">${fh("sinceFeed")}</span>${avg ? `<span class="small muted">${fh("avgGap", { d: duration(avg) })}</span>` : ""}</div>
      <div class="big-time num">${h ? `<span class="big">${h}</span><span class="unit">${fh("unitH")}</span>` : ""}<span class="big">${m}</span><span class="unit">${fh("unitM")}</span></div>
      ${avg ? `<div class="progress ${elapsed > avg ? "over" : ""}" aria-hidden="true"><span style="width:${Math.min(100, (elapsed / avg) * 100).toFixed(1)}%"></span></div>` : ""}
      <p class="status-line">${esc(clock(s.lastFeed.at))} ${esc(lastEvent ? title(lastEvent) : "")}${lastEvent ? ` · ${esc(meta(lastEvent))}` : ""}${expected ? `<br>${fh(elapsed > avg ? "pastExpected" : "expected", { time: expected })}` : ""}</p>
      ${lastBreast ? `<div class="row"><span class="chip feed">${fh("nextSide", { side: side(lastBreast.method === "breast_left" ? "breast_right" : "breast_left") })}</span></div>` : ""}`;
  }

  function renderSleep() {
    const { s, events, nowMs } = state;
    const el = $("#f-sleep");
    const open = s.sleep.sleepingNow;
    const tileLabel = $('[data-quick="sleep"] [data-label]', root);
    if (tileLabel) tileLabel.textContent = f(open ? "wokeUp" : "fellAsleep");
    const tileDot = $('[data-quick="sleep"] .dot', root);
    if (tileDot) tileDot.innerHTML = icon(open ? "sun" : "moon", 18);
    if (open) {
      const openEvent = events.find((e) => e.kind === "sleep" && !e.endedAt);
      el.className = "sleep-card on";
      el.innerHTML = `<span class="dot" aria-hidden="true">${icon("moon", 22)}</span>
        <span class="text"><span class="title">${fh("sleepingFor", { d: duration((nowMs - localMs(open.since)) / MINUTE) })}</span>
        <span class="meta">${fh("asleepAt", { time: clock(open.since) })}${openEvent?.recordedBy ? ` · ${esc(openEvent.recordedBy)}` : ""}</span></span>
        ${canWrite ? `<button type="button" class="btn sleep-btn" data-quick="sleep">${fh("wokeUp")}</button>` : ""}`;
    } else {
      const last = events.find((e) => e.kind === "sleep" && e.endedAt);
      el.className = "sleep-card";
      el.innerHTML = `<span class="dot k-sleep" aria-hidden="true">${icon("sun", 22)}</span>
        <span class="text"><span class="title">${fh("awake")}</span>
        <span class="meta">${last ? fh("wokeAt", { time: clock(last.endedAt), ago: ago((nowMs - localMs(last.endedAt)) / MINUTE) }) : fh("noSleepYet")}</span></span>
        ${canWrite ? `<button type="button" class="btn sm secondary" data-quick="sleep">${fh("fellAsleep")}</button>` : ""}`;
    }
  }

  function renderDiaper() {
    const { s, events } = state;
    const last = events.find((e) => e.kind === "diaper");
    $("#f-diaper").innerHTML = `<span class="text"><span class="small muted">${fh("lastDiaper")}</span>
      <span class="title">${s.lastDiaper ? `${esc(clock(s.lastDiaper.at))}${last ? ` · ${esc(diaperText(last))}` : ""}` : fh("none")}</span></span>
      <span class="small muted">${s.lastDiaper ? esc(ago(s.lastDiaper.minutesAgo)) : ""}</span>`;
  }

  function renderBath() {
    const { s, today } = state;
    const el = $("#f-bath");
    el.hidden = !s.lastBath;
    if (!s.lastBath) return;
    el.innerHTML = `<span class="text"><span class="small muted">${fh("lastBath")}</span>
      <span class="title">${esc(dayLabel(dateOf(s.lastBath.at), today))} ${esc(clock(s.lastBath.at))}</span></span>
      <span class="small muted">${esc(ago(s.lastBath.minutesAgo))}</span>`;
  }

  function renderToday() {
    const { s, events, nowMs, today } = state;
    const start = localMs(`${today} 00:00`);
    const pct = (ms) => Math.max(0, Math.min(100, ((ms - start) / DAY) * 100)).toFixed(2);
    const todays = events.filter((e) => e.ms >= start);
    const feeds = todays.filter((e) => e.kind === "feed");
    const diapers = todays.filter((e) => e.kind === "diaper");
    const sleeps = events.filter((e) => e.kind === "sleep" && (e.endMs ?? nowMs) > start);
    const nowPct = pct(nowMs);
    const lane = (label, marks) =>
      `<div class="lane"><span class="lane-label">${label}</span><div class="track"><span class="future" style="left:${nowPct}%"></span>${marks}</div></div>`;
    const feedMarks = feeds.map((e) => `<span class="mark" style="left:${pct(e.ms)}%" title="${esc(`${clock(e.occurredAt)} ${title(e)}`)}"></span>`).join("");
    const sleepBars = sleeps
      .map((e) => {
        const a = Math.max(e.ms, start);
        const b = Math.min(e.endMs ?? nowMs, nowMs);
        return `<span class="bar" style="left:${pct(a)}%;width:${Math.max(0, pct(b) - pct(a)).toFixed(2)}%" title="${esc(title(e))}"></span>`;
      })
      .join("");
    const diaperMarks = diapers
      .map((e) => `<span class="mark diaper ${e.diaper !== "wet" ? "dirty" : ""}" style="left:${pct(e.ms)}%" title="${esc(`${clock(e.occurredAt)} ${title(e)}`)}"></span>`)
      .join("");
    const sleepCount = sleeps.length;
    $("#f-today").innerHTML = `<div class="card-head"><h2>${fh("today")}</h2><span class="small muted">${fh("asOf", { time: clock(local(nowMs)) })}</span></div>
      <div class="timeline" role="img" aria-label="${fh("timelineAria", { feeds: feeds.length, sleeps: sleepCount, diapers: diapers.length })}">
        ${lane(fh("laneFeed"), feedMarks)}
        ${lane(fh("laneSleep"), sleepBars)}
        ${lane(fh("laneDiaper"), diaperMarks)}
        <div class="lane"><span class="lane-label"></span><div class="axis">
          ${[0, 6, 12, 18]
            .filter((h) => Math.abs((h / 24) * 100 - nowPct) > 8)
            .map((h) => `<span style="left:${(h / 24) * 100}%"${h === 0 ? ' class="first"' : ""}>${h}:00</span>`)
            .join("")}
          <span class="now" style="left:${nowPct}%">${fh("now")}</span>
        </div></div>
      </div>
      <div class="stats">
        <div class="stat"><span class="v num">${s.feeds.count}</span><span class="l">${fh("statFeeds")}</span></div>
        <div class="stat"><span class="v num">${esc(s.feeds.total)}</span><span class="l">${fh("statVolume")}</span></div>
        <div class="stat"><span class="v num">${s.diapers.count}</span><span class="l">${fh("statDiapers", { wet: s.diapers.wet, dirty: s.diapers.dirty })}</span></div>
        <div class="stat"><span class="v num">${esc(duration(s.sleep.minutes ?? 0))}</span><span class="l">${fh("statSleep", { n: sleepCount })}</span></div>
      </div>`;
  }

  function renderRecent() {
    const { events, today } = state;
    const shown = events.slice(0, 15);
    let lastDay = null;
    const rows = [];
    for (const e of shown) {
      const day = dateOf(e.occurredAt);
      if (day !== lastDay) {
        rows.push(`<div class="list-group">${esc(dayLabel(day, today))}</div>`);
        lastDay = day;
      }
      rows.push(`<div class="list-row">${dot(e)}
        <span class="text"><span class="title">${esc(title(e))}</span><span class="meta">${esc(meta(e))}</span></span>
        <span class="time">${esc(clock(e.occurredAt))}</span>
        ${
          canWrite
            ? `<details class="menu row-menu"><summary class="icon-btn plain" aria-label="${fh("entryMenu")}">${icon("more", 18)}</summary>
                <div class="menu-pop right" style="min-width:160px"><button type="button" data-edit="${esc(e.id)}">${icon("pencil", 18)}${fh("edit")}</button><button type="button" class="danger" data-delete="${esc(e.id)}">${icon("trash", 18)}${th("common.delete")}</button></div></details>`
            : ""
        }</div>`);
    }
    $("#f-recent").innerHTML = `<div class="card-head"><h2>${fh("recent")}</h2></div>
      <div class="list">${rows.length ? rows.join("") : `<div class="list-empty">${fh("empty")}</div>`}</div>`;
  }

  async function refresh() {
    const now = spaceNow(tz);
    const today = dateOf(now);
    const from = local(localMs(`${today} 00:00`) - DAY).replace(" ", "T");
    const [s, list] = await Promise.all([tool(spaceId, "summarize"), tool(spaceId, "list_events", { from, limit: 100 })]);
    const events = list.events.map((e) => ({ ...e, ms: localMs(e.occurredAt), endMs: e.endedAt ? localMs(e.endedAt) : null }));
    state = { s, events, nowMs: localMs(now), today };
    renderStatus();
    renderSleep();
    renderDiaper();
    renderBath();
    renderToday();
    renderRecent();
    renderAgenda(spaceId, $("#f-agenda"), { canWrite, compact: true, you, timeZone: tz }).catch(() => {});
    renderPhotos().catch(() => {});
  }

  // Latest photos: a strip of the newest album photos; tapping one opens it in the album.
  let shownPhotos = null;
  async function renderPhotos() {
    const box = $("#f-photos");
    const { photos } = await tool(spaceId, "list_photos", { limit: HOME_PHOTOS });
    const key = photos.map((p) => p.id).join(",");
    if (key === shownPhotos) return; // unchanged: don't reload the images
    shownPhotos = key;
    const album = `/spaces/${encodeURIComponent(spaceId)}/album`;
    if (!photos.length && !canWrite) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = `<div class="card-head"><h2>${fh("photos.title")}</h2>${photos.length ? `<a class="small" href="${esc(album)}">${fh("agenda.seeAll")}</a>` : ""}</div>
      ${
        photos.length
          ? `<div class="h-photos">${photos
              .map(
                (p) =>
                  `<a href="${esc(`${album}?photo=${encodeURIComponent(p.id)}`)}" aria-label="${esc([p.media === "video" ? fh("album.video") : "", p.caption, p.takenAt].filter(Boolean).join(" · "))}"${p.media === "video" ? ' class="h-video"' : ""}>${
                    p.urls.thumb ? `<img src="${esc(p.urls.thumb)}" alt="" loading="lazy" />` : ""
                  }${p.media === "video" ? `<span class="h-play">${icon("play", 14)}</span>` : ""}</a>`,
              )
              .join("")}</div>`
          : `<p class="small muted">${fh("photos.empty")}</p><a class="btn sm ghost h-photos-add" href="${esc(`${album}?upload=1`)}">${icon("plus", 16)}${fh("album.upload")}</a>`
      }`;
  }

  return { refresh };
}

// Trends -------------------------------------------------------------------------------

const G_PER = { g: 1, kg: 1000, lb: 453.59237, oz: 28.349523125 };

/** Line chart over time; points are { ms, value, label }. */
function lineChart({ points, baseline, cls, aria, format = (v) => String(v) }) {
  if (!points.length) return `<p class="list-empty" style="padding:24px 0">${fh("noData")}</p>`;
  if (points.length === 1 && !baseline) return `<p class="small muted" style="padding:12px 0">${fh("onePoint", { date: shortDate(points[0].label) })}</p>`;
  const W = 480;
  const top = 26;
  const bottom = 168;
  const values = points.map((p) => p.value).concat(baseline ? [baseline.value] : []);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.15;
  lo -= pad;
  hi += pad;
  const t0 = points[0].ms;
  const t1 = points[points.length - 1].ms;
  const x = (ms) => (t1 === t0 ? W / 2 : 24 + ((ms - t0) / (t1 - t0)) * (W - 48));
  const y = (v) => top + ((hi - v) / (hi - lo)) * (bottom - top);
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  const last = points[points.length - 1];
  return `<svg class="chart ${cls}" viewBox="0 0 ${W} 200" width="100%" role="img" aria-label="${esc(aria)}">
    <line class="grid" x1="0" y1="${bottom}" x2="${W}" y2="${bottom}"/>
    ${baseline ? `<line class="base" x1="0" y1="${y(baseline.value)}" x2="${W}" y2="${y(baseline.value)}"/><text x="${W}" y="${y(baseline.value) - 6}" text-anchor="end">${esc(baseline.label)}</text>` : ""}
    <polyline class="line" points="${points.map((p) => `${x(p.ms).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")}"/>
    ${points.map((p, i) => `<circle class="pt${i === points.length - 1 ? " last" : ""}" cx="${x(p.ms).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${i === points.length - 1 ? 5 : 4}"><title>${esc(`${p.label}: ${format(p.value)}`)}</title></circle>`).join("")}
    <text class="strong" x="${x(last.ms).toFixed(1)}" y="${(y(last.value) - 12).toFixed(1)}" text-anchor="${points.length > 1 ? "end" : "middle"}">${esc(format(last.value))}</text>
    ${points
      .map((p, i) => (i % labelEvery === 0 || i === points.length - 1 ? `<text x="${x(p.ms).toFixed(1)}" y="192" text-anchor="middle">${esc(shortDate(p.label))}</text>` : ""))
      .join("")}
  </svg>`;
}

/**
 * Bars per day. Each bar has { label, current, parts: [{ value, cls }] }; a bar with
 * several parts draws them side by side (e.g. wet and dirty diapers).
 */
function barChart({ bars, aria, cls = "", format = (v) => String(v) }) {
  const W = 480;
  const bottom = 160;
  const max = Math.max(1, ...bars.flatMap((b) => b.parts.map((p) => p.value)));
  const slot = W / bars.length;
  const n = Math.max(1, ...bars.map((b) => b.parts.length));
  const gap = n > 1 ? 2 : 0;
  const bw = Math.min(n > 1 ? 16 : 28, (slot * 0.7 - gap * (n - 1)) / n);
  return `<svg class="chart bars ${cls}" viewBox="0 0 ${W} 190" width="100%" role="img" aria-label="${esc(aria)}">
    <line class="grid" x1="0" y1="${bottom}" x2="${W}" y2="${bottom}"/>
    ${bars
      .map((b, i) => {
        const cx = slot * i + slot / 2;
        const left = cx - (b.parts.length * bw + (b.parts.length - 1) * gap) / 2;
        const rects = b.parts
          .map((p, j) => {
            const h = (p.value / max) * (bottom - 24);
            const x = left + j * (bw + gap);
            return `<rect class="${[p.cls, b.current ? "current" : ""].filter(Boolean).join(" ")}" x="${x.toFixed(1)}" y="${(bottom - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${n > 1 ? 3 : 5}"><title>${esc(`${b.label}${p.title ? ` · ${p.title}` : ""}: ${format(p.value)}`)}</title></rect>
              <text x="${(x + bw / 2).toFixed(1)}" y="${(bottom - h - 6).toFixed(1)}" text-anchor="middle" class="strong${n > 1 ? " tight" : ""}">${esc(format(p.value))}</text>`;
          })
          .join("");
        return `${rects}${bars.length <= 14 ? `<text x="${cx.toFixed(1)}" y="180" text-anchor="middle">${esc(b.current ? f("todayShort") : shortDate(b.label))}</text>` : ""}`;
      })
      .join("")}
  </svg>`;
}

/** Average over the finished days (today is still in progress), one decimal. */
const avgOf = (values) => (values.length ? Math.round((values.reduce((a, v) => a + v, 0) / values.length) * 10) / 10 : null);

function renderTrends(ctx) {
  const { spaceId, space, root } = ctx;
  const tz = space.timezone;
  const settings = space.settings ?? {};
  const showOutdoor = settings.showOutdoorTime !== false;
  let range = 7;
  root.innerHTML = `<div class="stack">
    <div class="page-head">
      <div><h1>${fh("view.trends")}</h1><p class="sub" id="t-range"></p></div>
      <div class="seg" role="radiogroup" aria-label="${fh("range")}" id="t-seg">
        <button type="button" role="radio" data-value="7" aria-checked="true">${fh("days", { n: 7 })}</button>
        <button type="button" role="radio" data-value="14" aria-checked="false">${fh("days", { n: 14 })}</button>
      </div>
    </div>
    <div class="cols">
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-weight"><div class="skeleton" style="height:220px"></div></section>
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-height"><div class="skeleton" style="height:220px"></div></section>
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-head"><div class="skeleton" style="height:220px"></div></section>
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-jaundice"><div class="skeleton" style="height:220px"></div></section>
    </div>
    <section class="card stack-sm" id="t-feeds"><div class="skeleton" style="height:200px"></div></section>
    <div class="cols">
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-diapers"><div class="skeleton" style="height:200px"></div></section>
      <section class="card stack-sm grow" style="flex:1 1 380px" id="t-sleep"><div class="skeleton" style="height:200px"></div></section>
    </div>
    ${showOutdoor ? `<section class="card stack-sm" id="t-outdoor"><div class="skeleton" style="height:200px"></div></section>` : ""}
    <section class="card flush" id="t-table"></section>
  </div>`;
  choiceGroup($("#t-seg"), {
    attr: "aria-checked",
    onChange: (v) => {
      range = Number(v);
      refresh();
    },
  });

  const header = (label, value, badge) => {
    const [n, u] = splitUnit(value);
    return `<div class="spread" style="align-items:flex-start"><div style="display:flex;flex-direction:column"><span class="small muted">${label}</span>
      <span class="trend-value num">${esc(n)} <small>${esc(u)}</small></span></div>${badge ?? ""}</div>`;
  };

  async function refresh() {
    const today = dateOf(spaceNow(tz));
    const days = Array.from({ length: range }, (_, i) => local(localMs(`${today} 00:00`) - (range - 1 - i) * DAY).slice(0, 10));
    $("#t-range").textContent = `${shortDate(days[0])} – ${shortDate(today)}`;
    const [s, weights, heights, heads, bilirubin, ...daily] = await Promise.all([
      tool(spaceId, "summarize"),
      tool(spaceId, "list_events", { kind: "weight", limit: 100 }),
      tool(spaceId, "list_events", { kind: "height", limit: 100 }),
      tool(spaceId, "list_events", { kind: "head", limit: 100 }),
      tool(spaceId, "list_events", { kind: "jaundice", limit: 100 }),
      ...days.map((date) => tool(spaceId, "summarize", { date })),
    ]);

    // Weight
    const wPoints = weights.events
      .map((e) => ({ ms: localMs(e.occurredAt), value: num(e.weight), label: dateOf(e.occurredAt) }))
      .filter((p) => Number.isFinite(p.value))
      .reverse();
    const wUnit = settings.weightUnit ?? "g";
    const birth = settings.birthWeightG ? Math.round((settings.birthWeightG / G_PER[wUnit]) * 100) / 100 : null;
    if (birth && settings.birthDate) wPoints.unshift({ ms: localMs(`${settings.birthDate} 00:00`), value: birth, label: settings.birthDate });
    const g = s.growth;
    const wBadge = g?.sinceBirth ? `<span class="chip ok">${fh("sinceBirthBadge", { change: g.sinceBirth.change, percent: g.sinceBirth.percent })}</span>` : "";
    $("#t-weight").innerHTML = `${header(fh("weight"), g?.latest?.weight ?? "—", wBadge)}
      ${lineChart({ points: wPoints, baseline: birth ? { value: birth, label: f("birthLine", { value: `${birth} ${wUnit}` }) } : null, cls: "weight", aria: f("weightAria", { n: wPoints.length }), format: (v) => `${v} ${wUnit}` })}
      ${!wPoints.length ? "" : `<p class="small muted">${fh("weightNote")}</p>`}`;

    // Height: height entries plus weigh-ins that recorded a length. Newest first.
    const measured = [...heights.events, ...weights.events].filter((e) => e.length).sort((a, b) => localMs(b.occurredAt) - localMs(a.occurredAt));
    const hPoints = measured.map((e) => ({ ms: localMs(e.occurredAt), value: num(e.length), label: dateOf(e.occurredAt) })).reverse();
    const hUnit = settings.lengthUnit ?? "cm";
    $("#t-height").innerHTML = `${header(fh("height"), g?.latestHeight?.height ?? "—")}
      ${lineChart({ points: hPoints, cls: "height", aria: f("heightAria", { n: hPoints.length }), format: (v) => `${v} ${hUnit}` })}`;

    // Head circumference: head entries plus weigh-ins and heights that recorded it. Newest first.
    const headed = [...heads.events, ...heights.events, ...weights.events].filter((e) => e.headCircumference).sort((a, b) => localMs(b.occurredAt) - localMs(a.occurredAt));
    const cPoints = headed.map((e) => ({ ms: localMs(e.occurredAt), value: num(e.headCircumference), label: dateOf(e.occurredAt) })).reverse();
    $("#t-head").innerHTML = `${header(fh("head"), g?.latestHead?.headCircumference ?? "—")}
      ${lineChart({ points: cPoints, cls: "head", aria: f("headAria", { n: cPoints.length }), format: (v) => `${v} ${hUnit}` })}`;

    // Jaundice
    const jPoints = bilirubin.events
      .map((e) => ({ ms: localMs(e.occurredAt), value: num(e.bilirubin), label: dateOf(e.occurredAt) }))
      .filter((p) => Number.isFinite(p.value))
      .reverse();
    const j = s.jaundice;
    const jBadge = j?.change ? `<span class="chip info">${fh("trendBadge", { change: j.change.change, trend: f(`trend.${j.change.trend}`) })}</span>` : "";
    const jUnit = settings.bilirubinUnit === "umol/L" ? "μmol/L" : "mg/dL";
    $("#t-jaundice").innerHTML = `${header(fh("jaundice"), j?.latest?.value ?? "—", jBadge)}
      ${lineChart({ points: jPoints, cls: "jaundice", aria: f("jaundiceAria", { n: jPoints.length }), format: (v) => `${v} ${jUnit}` })}`;

    // Feeds per day
    const counts = daily.map((d, i) => ({ label: days[i], current: days[i] === today, parts: [{ value: d.feeds.count }] }));
    const done = (list) => list.filter((_, i) => days[i] !== today);
    const avg = avgOf(done(daily).map((d) => d.feeds.count));
    $("#t-feeds").innerHTML = `${header(fh("feedsPerDay"), avg === null ? "—" : f("perDay", { n: avg }))}
      ${barChart({ bars: counts, aria: f("feedsAria", { list: counts.map((c) => c.parts[0].value).join(", ") }) })}`;

    // Diapers per day: wet (pee) and dirty (poop) side by side; "both" counts toward each.
    const wetName = f("diaper.wet");
    const dirtyName = f("diaper.dirty");
    const diaperBars = daily.map((d, i) => ({
      label: days[i],
      current: days[i] === today,
      parts: [
        { value: d.diapers.wet, cls: "wet", title: wetName },
        { value: d.diapers.dirty, cls: "dirty", title: dirtyName },
      ],
    }));
    const wetAvg = avgOf(done(daily).map((d) => d.diapers.wet));
    const dirtyAvg = avgOf(done(daily).map((d) => d.diapers.dirty));
    const changesAvg = avgOf(done(daily).map((d) => d.diapers.count));
    const legend = `<div class="legend small muted"><span><i class="sw wet"></i>${esc(wetName)}${wetAvg === null ? "" : ` ${esc(f("perDay", { n: wetAvg }))}`}</span>
      <span><i class="sw dirty"></i>${esc(dirtyName)}${dirtyAvg === null ? "" : ` ${esc(f("perDay", { n: dirtyAvg }))}`}</span></div>`;
    $("#t-diapers").innerHTML = `${header(fh("diapersPerDay"), changesAvg === null ? "—" : f("perDay", { n: changesAvg }))}
      ${barChart({ bars: diaperBars, cls: "diapers", aria: f("diapersAria", { list: daily.map((d) => `${d.diapers.wet}/${d.diapers.dirty}`).join(", ") }) })}
      ${legend}`;

    // Sleep per day, in hours.
    const hours = (minutes) => Math.round(((minutes ?? 0) / 60) * 10) / 10;
    const sleepBars = daily.map((d, i) => ({ label: days[i], current: days[i] === today, parts: [{ value: hours(d.sleep.minutes) }] }));
    const sleepAvg = avgOf(done(daily).map((d) => d.sleep.minutes ?? 0));
    $("#t-sleep").innerHTML = `${header(fh("sleepPerDay"), sleepAvg === null ? "—" : duration(sleepAvg))}
      ${barChart({ bars: sleepBars, cls: "sleep", format: (v) => String(v), aria: f("sleepAria", { list: sleepBars.map((b) => b.parts[0].value).join(", ") }) })}
      <p class="small muted">${fh("sleepNote")}</p>`;

    // Time outdoors per day, in minutes (when the space shows it).
    if (showOutdoor) {
      const outdoorBars = daily.map((d, i) => ({ label: days[i], current: days[i] === today, parts: [{ value: d.outdoor?.minutes ?? 0 }] }));
      const outdoorAvg = avgOf(done(daily).map((d) => d.outdoor?.minutes ?? 0));
      $("#t-outdoor").innerHTML = `${header(fh("outdoorPerDay"), outdoorAvg === null ? "—" : duration(Math.round(outdoorAvg)))}
        ${barChart({ bars: outdoorBars, cls: "outdoor", aria: f("outdoorAria", { list: outdoorBars.map((b) => b.parts[0].value).join(", ") }) })}
        <p class="small muted">${fh("outdoorNote")}</p>`;
    }

    // Daily table
    const weightOn = (day) => weights.events.find((e) => dateOf(e.occurredAt) === day)?.weight ?? "—";
    const heightOn = (day) => measured.find((e) => dateOf(e.occurredAt) === day)?.length ?? "—";
    const headOn = (day) => headed.find((e) => dateOf(e.occurredAt) === day)?.headCircumference ?? "—";
    const rows = days
      .map((day, i) => ({ day, d: daily[i] }))
      .reverse()
      .map(
        ({ day, d }) => `<tr class="${day === today ? "current" : ""}">
          <td>${esc(dayLabel(day, today))}</td>
          <td class="r">${d.feeds.count}</td>
          <td class="r">${(d.feeds.byMethod.breast_left ?? 0) + (d.feeds.byMethod.breast_right ?? 0)}</td>
          <td class="r">${esc(d.feeds.total)}</td>
          <td class="r">${d.diapers.wet} / ${d.diapers.dirty}</td>
          <td class="r">${esc(duration(d.sleep.minutes ?? 0))}</td>
          ${showOutdoor ? `<td class="r">${esc(duration(d.outdoor?.minutes ?? 0))}</td>` : ""}
          <td class="r">${esc(weightOn(day))}</td>
          <td class="r">${esc(heightOn(day))}</td>
          <td class="r">${esc(headOn(day))}</td></tr>`,
      )
      .join("");
    $("#t-table").innerHTML = `<div class="card-head"><h2>${fh("dailyTable")}</h2></div>
      <div class="table-wrap"><table class="table" style="min-width:720px">
        <thead><tr><th>${fh("colDate")}</th><th class="r">${fh("colFeeds")}</th><th class="r">${fh("colNursing")}</th><th class="r">${fh("colVolume")}</th>
          <th class="r">${fh("colDiapers")}</th><th class="r">${fh("colSleep")}</th>${showOutdoor ? `<th class="r">${fh("colOutdoor")}</th>` : ""}<th class="r">${fh("colWeight")}</th><th class="r">${fh("colHeight")}</th><th class="r">${fh("colHead")}</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }

  return { refresh };
}

// Growth to-dos (shared by home and the growth page) ------------------------------------

/** "12/2 10:30" in the viewer's locale for a family to-do. */
const customWhen = (c) => [shortDate(c.date), c.time].filter(Boolean).join(" ");

/** Add or edit one of the family's own to-dos. */
function customSheet(spaceId, tz, item, onDone) {
  const c = item?.custom;
  const tomorrow = local(localMs(`${dateOf(spaceNow(tz))} 00:00`) + DAY).slice(0, 10);
  const repeat = c?.repeat ?? "none";
  openSheet({
    title: f(c ? "agenda.editTitle" : "agenda.addTitle"),
    submitLabel: f("save"),
    body: `<label class="field">${fh("agenda.text")}<input name="text" maxlength="100" required value="${esc(c?.text ?? "")}" placeholder="${fh("agenda.textPlaceholder")}" /></label>
      <div class="row" style="gap:12px;flex-wrap:wrap">
        <label class="field" style="flex:1 1 140px">${fh("agenda.date")}<input type="date" name="date" required value="${esc(c?.date ?? tomorrow)}" /></label>
        <label class="field" style="flex:1 1 110px">${fh("agenda.time")}<input type="time" name="time" value="${esc(c?.time ?? "")}" /></label>
      </div>
      <div class="stack-sm"><span class="field-label">${fh("agenda.repeat")}</span>
        <div class="choices" style="--n:3" data-group="repeat">${["none", "daily", "weekly"]
          .map((r) => `<button type="button" class="choice-btn" data-value="${r}" aria-pressed="${r === repeat}">${fh(`agenda.repeat.${r}`)}</button>`)
          .join("")}</div></div>
      ${c ? `<button type="button" class="btn ghost danger" data-delete>${fh("agenda.delete")}</button>` : ""}`,
    onMount: (dialog, form) => {
      const getRepeat = choiceGroup($('[data-group="repeat"]', form));
      form.submitHandler = async () => {
        const text = form.elements.text.value.trim();
        if (!text) throw new Error(f("agenda.textRequired"));
        const input = { text, date: form.elements.date.value, repeat: getRepeat() ?? "none" };
        const time = form.elements.time.value;
        if (c) {
          await tool(spaceId, "update_agenda_item", { id: c.id, ...input, time: time || null });
          toast(t("common.saved"), { timeout: 2500 });
        } else {
          await tool(spaceId, "add_agenda_item", time ? { ...input, time } : input);
          toast(f("agenda.added", { what: text }), { timeout: 2500 });
        }
        onDone();
      };
      $("[data-delete]", form)?.addEventListener("click", async () => {
        if (!(await confirmDialog({ title: f("agenda.deleteConfirm"), confirmLabel: f("agenda.delete"), danger: true }))) return;
        try {
          await tool(spaceId, "delete_agenda_item", { id: c.id });
          toast(f("agenda.deleted"), { timeout: 2500 });
          dialog.close();
          onDone();
        } catch (error) {
          toastError(error);
        }
      });
    },
    onSubmit: (form) => form.submitHandler(),
  });
}

/**
 * Renders the agenda into `box`: the guide's to-dos plus the family's own. Compact (home) shows today's
 * daily items and family to-dos due today or overdue. Hidden only when there is nothing to show or add.
 */
async function renderAgenda(spaceId, box, { canWrite, compact, you, timeZone }) {
  if (!box) return;
  const a = await tool(spaceId, "get_agenda", { lang: LOCALE === "zh-CN" ? "zh-CN" : "en" });
  const today = a.date;
  const daily = a.items.filter((i) => i.cadence === "daily");
  const shown = compact ? a.items.filter((i) => i.cadence === "daily" || (i.custom && i.custom.repeat === "none" && i.custom.date <= today)) : a.items;
  if (!shown.length && !canWrite) {
    box.hidden = true;
    return;
  }
  const canEdit = (i) => canWrite && i.custom && (i.custom.addedById === you?.userId || RANK[you?.role] >= RANK.admin);
  const row = (i) => {
    const who = i.checked ? f("agenda.doneBy", { who: i.checked.by }) : i.doneByData ? f("agenda.doneByLog") : i.doneByPhoto ? f("agenda.doneByPhoto") : "";
    const disabled = !canWrite || ((i.doneByData || i.doneByPhoto) && !i.checked);
    const album = `/spaces/${encodeURIComponent(spaceId)}/album?milestone=${encodeURIComponent(i.key)}`;
    // First times: the album photos linked to it, or a link to add one.
    const photos = !Array.isArray(i.photos)
      ? ""
      : i.photos.length
        ? `<a class="a-photos" href="${esc(album)}" aria-label="${fh("agenda.seePhotos")}">${i.photos.map((p) => (p.thumb ? `<img src="${esc(p.thumb)}" alt="" loading="lazy" />` : `<span class="a-video">${icon("play", 18)}</span>`)).join("")}</a>`
        : canWrite
          ? `<a class="a-photos-add small" href="${esc(`${album}&upload=1`)}">${icon("plus", 14)}${fh("agenda.addPhoto")}</a>`
          : "";
    const tag = i.custom
      ? `<span class="chip src-chip" title="${fh("agenda.addedBy", { who: i.custom.addedBy })}">${fh("agenda.family")}</span>`
      : sourceChips(i.sources, a.sources);
    const when = i.custom && i.custom.repeat === "none" ? `<span class="small ${i.custom.overdue ? "a-overdue" : "muted"}"> · ${esc(customWhen(i.custom))}${i.custom.overdue ? ` · ${fh("agenda.overdue")}` : ""}</span>` : "";
    return `<li class="${i.done ? "done" : ""}"><label class="a-item">
        <input type="checkbox" data-key="${esc(i.key)}" ${i.done ? "checked" : ""} ${disabled ? "disabled" : ""} />
        <span class="a-text">${esc(i.text)}${when}${who ? `<span class="small muted"> · ${esc(who)}</span>` : ""}</span></label>${photos}
        <span class="g-src">${tag}${canEdit(i) ? `<button type="button" class="icon-btn plain sm" data-edit="${esc(i.key)}" aria-label="${fh("agenda.edit")}">${icon("more", 16)}</button>` : ""}</span></li>`;
  };
  const group = (cadence) => {
    const items = shown.filter((i) => i.cadence === cadence);
    if (!items.length) return "";
    return `${compact ? "" : `<h3 class="a-group">${fh(`agenda.${cadence}`)}</h3>`}<ul class="g-list a-list">${items.map(row).join("")}</ul>`;
  };
  const done = daily.filter((i) => i.done).length;
  const links = [
    daily.length ? fh("agenda.progress", { done, total: daily.length }) : "",
    compact ? `<a href="/spaces/${esc(spaceId)}/growth">${fh("agenda.seeAll")}</a>` : "",
  ].filter(Boolean).join(" · ");
  box.hidden = false;
  box.innerHTML = `<div class="card-head"><h2>${fh("agenda.title")}</h2><span class="small muted">${links}</span></div>
    ${shown.length ? `${group("daily")}${group("weekly")}${group("once")}` : `<p class="small muted">${fh("agenda.empty")}</p>`}
    ${canWrite ? `<button type="button" class="btn sm ghost" data-add-todo>${fh("agenda.add")}</button>` : ""}`;
  const again = () => renderAgenda(spaceId, box, { canWrite, compact, you, timeZone }).catch(() => {});
  $("[data-add-todo]", box)?.addEventListener("click", () => customSheet(spaceId, timeZone, null, again));
  $$("[data-edit]", box).forEach((b) => b.addEventListener("click", () => customSheet(spaceId, timeZone, a.items.find((i) => i.key === b.dataset.edit), again)));
  $$("input[data-key]", box).forEach((cb) =>
    cb.addEventListener("change", async () => {
      const item = a.items.find((i) => i.key === cb.dataset.key);
      try {
        if (cb.checked) {
          await tool(spaceId, "check_agenda_item", { key: item.key });
          toast(f("agenda.checked", { what: item.text }), { timeout: 2500 });
        } else {
          await tool(spaceId, "uncheck_agenda_item", { key: item.key });
          toast(f("agenda.unchecked", { what: item.text }), { timeout: 2500 });
        }
      } catch (error) {
        toastError(error);
      }
      again();
    }),
  );
}

// Growth guide -------------------------------------------------------------------------

const guideLang = () => (LOCALE === "zh-CN" ? "zh-CN" : "en");

function sourceChips(ids, sources) {
  return ids
    .map((id) => {
      const s = sources[id];
      if (!s) return "";
      return s.url
        ? `<a class="chip src-chip" href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.name)}">${esc(s.label)}</a>`
        : `<span class="chip src-chip" title="${esc(s.name)}">${esc(s.label)}</span>`;
    })
    .join("");
}

function guideList(items, sources) {
  if (!items.length) return `<p class="small muted">${fh("growth.empty")}</p>`;
  return `<ul class="g-list">${items.map((i) => `<li><span>${esc(i.text)}</span><span class="g-src">${sourceChips(i.sources, sources)}</span></li>`).join("")}</ul>`;
}

function renderGrowth(ctx) {
  const { spaceId, you, root } = ctx;
  const isAdmin = RANK[you.role] >= RANK.admin;
  const canWrite = RANK[you.role] >= RANK.member;
  root.innerHTML = `<div class="stack">
    <div class="page-head"><div><h1>${fh("view.growth")}</h1><p class="sub" id="g-age"></p></div></div>
    <section class="card stack-sm" id="g-agenda" hidden></section>
    <div class="stack" id="g-body"><div class="skeleton" style="height:220px"></div></div>
    ${isAdmin ? `<section class="card flush" id="g-settings"></section>` : ""}
    <p class="small muted">${fh("growth.disclaimer")}</p>
  </div>`;
  let settingsDrawn = false;
  let warningsOpen = location.hash === "#warnings";
  let warningsShown = false;

  function drawSettings(g) {
    const box = $("#g-settings");
    if (!box || settingsDrawn) return;
    settingsDrawn = true;
    box.innerHTML = `<div class="setting-row"><span class="text"><span class="title">${fh("growth.enabled")}</span></span>
        <button type="button" class="switch" role="switch" id="g-enabled" aria-checked="${g.enabled}" aria-label="${fh("growth.enabled")}"></button></div>
      <div class="setting-row" style="align-items:flex-start"><span class="text"><span class="title">${fh("growth.sources")}</span><span class="meta">${fh("growth.sourcesHint")}</span></span>
        <div class="g-sources">${(g.allSources ?? [])
          .map((s) => `<label class="g-source"><input type="checkbox" value="${esc(s.id)}" ${s.enabled ? "checked" : ""} /> <span title="${esc(s.name)}">${esc(s.label)}</span></label>`)
          .join("")}</div></div>`;
    const save = async (input) => {
      try {
        await tool(spaceId, "set_guide_settings", input);
        toast(t("common.saved"), { timeout: 2500 });
        refresh();
      } catch (error) {
        toastError(error);
      }
    };
    const enabled = $("#g-enabled");
    enabled.addEventListener("click", () => {
      const on = enabled.getAttribute("aria-checked") !== "true";
      enabled.setAttribute("aria-checked", String(on));
      save({ guideEnabled: on });
    });
    $$(".g-source input", box).forEach((cb) =>
      cb.addEventListener("change", () => {
        const chosen = $$(".g-source input", box).filter((c) => c.checked).map((c) => c.value);
        if (!chosen.length) {
          cb.checked = true;
          toast(f("growth.needOne"), { error: true });
          return;
        }
        save({ guideSources: chosen });
      }),
    );
  }

  async function refresh() {
    renderAgenda(spaceId, $("#g-agenda"), { canWrite, compact: false, you, timeZone: ctx.space.timezone }).catch(() => {});
    let g;
    try {
      g = await tool(spaceId, "get_milestones", { lang: guideLang() });
    } catch (error) {
      if (error.code !== "invalid_input") throw error;
      $("#g-age").textContent = "";
      $("#g-body").innerHTML = `<section class="card"><p>${fh("growth.noBirth")}</p></section>`;
      return;
    }
    if (!g.enabled) {
      $("#g-age").textContent = "";
      $("#g-body").innerHTML = `<section class="card"><p>${fh("growth.off")}</p></section>`;
      drawSettings(g);
      return;
    }
    // In the first month the age reads in days ("4 days old"), after that in months.
    const ageText = !g.age ? "" : g.age.months === 0 ? fn("ageDay", "ageDays", Math.max(0, g.age.days)) : fn("growth.ageMonth", "growth.ageMonths", g.age.months);
    const age = g.age ? [ageText, g.age.corrected ? f("growth.corrected") : ""].filter(Boolean).join(" · ") : "";
    $("#g-age").textContent = [g.band.title, age].filter(Boolean).join(" · ");
    const section = (key, items, extra = "") =>
      `<section class="card stack-sm"><div class="card-head"><h2>${fh(key)}</h2></div>${extra}${guideList(items, g.sources)}</section>`;
    $("#g-body").innerHTML = `
      ${section("growth.milestones", g.milestones, `<p class="small muted">${fh("growth.milestonesHint")}</p>`)}
      ${section("growth.activities", g.activities)}
      ${g.notes.length ? section("growth.notes", g.notes) : ""}
      ${g.warnings.length ? `<section class="card stack-sm" id="warnings"><details class="g-warn" ${warningsOpen ? "open" : ""}><summary><h2>${fh("growth.warnings")}</h2></summary>${guideList(g.warnings, g.sources)}</details></section>` : ""}
      ${g.next !== null ? `<p class="small muted">${esc(fn("growth.nextOne", "growth.next", g.next))}</p>` : ""}`;
    drawSettings(g);
    // Opened from a warning-sign reminder (…/growth#warnings): show the section once.
    if (warningsOpen && !warningsShown) {
      warningsShown = true;
      $("#warnings")?.scrollIntoView({ block: "start" });
    }
    $("#warnings details")?.addEventListener("toggle", (e) => (warningsOpen = e.target.open));
  }

  return { refresh };
}

/** Photos in the home page's latest-photos strip. */
const HOME_PHOTOS = 6;

/**
 * The type's rows on the platform's family & settings page (admins only): what the web app
 * shows. Saved through set_display_settings, like an agent would.
 */
export function settingsSection(ctx) {
  const { spaceId, space, you } = ctx;
  if (RANK[you.role] < RANK.admin) return "";
  const on = (space.settings ?? {}).showOutdoorTime !== false;
  return {
    html: `<h2 class="group-title">${fh("settings.display")}</h2>
      <section class="card flush">
        <div class="setting-row">
          <span class="text"><span class="title">${fh("settings.showOutdoor")}</span><span class="meta">${fh("settings.showOutdoorHint")}</span></span>
          <button type="button" class="switch" role="switch" id="f-show-outdoor" aria-checked="${on}" aria-label="${fh("settings.showOutdoor")}"></button>
        </div>
      </section>`,
    wire(root) {
      const sw = $("#f-show-outdoor", root);
      sw?.addEventListener("click", async () => {
        const next = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", String(next));
        try {
          await tool(spaceId, "set_display_settings", { showOutdoorTime: next });
          space.settings = { ...(space.settings ?? {}), showOutdoorTime: next };
          toast(t("common.saved"), { timeout: 2500 });
        } catch (error) {
          sw.setAttribute("aria-checked", String(!next));
          toastError(error);
        }
      });
    },
  };
}

export const views = { home: renderHome, trends: renderTrends, growth: renderGrowth, album: renderAlbum };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId, timeZone) {
  const s = await tool(spaceId, "summarize");
  const facts = [{ label: f("lastFeedLabel"), value: s.lastFeed ? ago(s.lastFeed.minutesAgo) : f("none") }];
  if (s.sleep.sleepingNow) {
    facts.push({ label: f("nowLabel"), value: f("sleepingFor", { d: duration((localMs(spaceNow(timeZone)) - localMs(s.sleep.sleepingNow.since)) / MINUTE) }), tone: "sleep" });
  } else {
    facts.push({ label: f("lastDiaperLabel"), value: s.lastDiaper ? ago(s.lastDiaper.minutesAgo) : f("none") });
  }
  return facts;
}
