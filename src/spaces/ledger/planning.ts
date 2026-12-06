// Phase 3: monthly budgets per category and recurring bills, with their reminders.

import * as z from "zod/v4";

import { parseSpaceTime } from "../../lib/time";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import type { ReadContext, ReadTool, ReminderDue, ToolContext, WritePlan, WriteTool } from "../../platform/space-type";
import { Chart, memberNames, settingsOf, t, today } from "./core";
import { buildLines, createActivity, decimal, type Entry, entryFields, type EntryInput, insertLines, insertTxn, newTxn, presentEntry, snapshot, specFromInput } from "./entries";
import { displayMoney, formatMinor, parseAmount } from "./money";
import { RECURRENCES } from "./schema";

export const BUDGET_ENTITY = "ledger_budget";
export const RECURRING_ENTITY = "ledger_recurring";

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The next occurrence after `date` for a bill anchored on `anchorDay`. */
export function nextOccurrence(date: string, every: (typeof RECURRENCES)[number], anchorDay: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  if (every === "weekly") return new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10);
  const year = every === "yearly" ? y + 1 : m === 12 ? y + 1 : y;
  const month = every === "yearly" ? m : m === 12 ? 1 : m + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(anchorDay, daysIn(year, month))).padStart(2, "0")}`;
}

const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

type BudgetRow = { account_id: string; amount: number };

async function loadBudgets(ctx: ReadContext): Promise<BudgetRow[]> {
  return (await ctx.env.DB.prepare("SELECT account_id, amount FROM ledger_budget WHERE space_id = ?").bind(ctx.space.id).all<BudgetRow>()).results;
}

/** Spending per budgeted category (sub-categories included) for one month. */
async function budgetStatus(ctx: ReadContext, month: string) {
  const chart = await Chart.load(ctx);
  const base = settingsOf(ctx).baseCurrency;
  const budgets = await loadBudgets(ctx);
  const rows = await ctx.env.DB.prepare(
    `SELECT l.account_id, SUM(l.base_amount) AS base FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id
     WHERE l.space_id = ? AND t.deleted_at IS NULL AND substr(t.date, 1, 7) = ? GROUP BY l.account_id`,
  )
    .bind(ctx.space.id, month)
    .all<{ account_id: string; base: number }>();
  const spentBy = new Map(rows.results.map((r) => [r.account_id, r.base]));
  return budgets
    .filter((b) => chart.byId.has(b.account_id))
    .map((b) => {
      const account = chart.get(b.account_id);
      let spent = 0;
      for (const id of chart.subtree(account.id)) spent += spentBy.get(id) ?? 0;
      return { account, chart, budget: b.amount, spent, base };
    })
    .sort((a, b) => b.spent / b.budget - a.spent / a.budget);
}

const setBudgetShape = {
  category: z.string().describe("Expense category: id, path (支出:餐饮) or unique name; its sub-categories count too"),
  amount: decimal("Monthly budget in the base currency; null or \"0\" removes it").nullable(),
};

export const setBudget: WriteTool<typeof setBudgetShape> = {
  kind: "write",
  name: "set_budget",
  title: "Set a monthly budget",
  description: "Set or remove the monthly budget of an expense category. Members are reminded at 80% and 100%. Admins and the owner only.",
  minRole: "admin",
  input: setBudgetShape,
  async plan(ctx, input): Promise<WritePlan> {
    const chart = await Chart.load(ctx);
    const account = chart.resolve(input.category, { types: ["expense"], field: "category" });
    const base = settingsOf(ctx).baseCurrency;
    const amount = input.amount === null ? 0 : parseAmount(input.amount, base, "amount", { allowZero: true });
    const before = (await loadBudgets(ctx)).find((b) => b.account_id === account.id)?.amount ?? null;
    const statement = amount
      ? ctx.env.DB.prepare(
          "INSERT INTO ledger_budget (space_id, account_id, amount, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (space_id, account_id) DO UPDATE SET amount = excluded.amount, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        ).bind(ctx.space.id, account.id, amount, ctx.actor.userId, ctx.now.getTime())
      : ctx.env.DB.prepare("DELETE FROM ledger_budget WHERE space_id = ? AND account_id = ?").bind(ctx.space.id, account.id);
    const path = chart.path(account);
    return {
      statements: [statement],
      result: { category: path, budget: amount ? formatMinor(amount, base) : null },
      activity: {
        entityType: BUDGET_ENTITY,
        entityId: account.id,
        action: "update",
        summary: amount ? t(ctx).budgetSet(ctx.actor.displayName, path, displayMoney(amount, base)) : t(ctx).budgetRemoved(ctx.actor.displayName, path),
        data: { before: { amount: before }, after: { amount: amount || null } },
      },
    };
  },
};

export function undoBudget(ctx: ToolContext, target: { seq: number; entityId: string; summary: string; data: string }): WritePlan {
  if (!hasRole(ctx.actor.role, "admin")) throw new SpaceError("forbidden", "Only admins can change budgets.");
  const before = (JSON.parse(target.data) as { before: { amount: number | null } }).before.amount;
  return {
    statements: [
      before
        ? ctx.env.DB.prepare(
            "INSERT INTO ledger_budget (space_id, account_id, amount, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (space_id, account_id) DO UPDATE SET amount = excluded.amount, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
          ).bind(ctx.space.id, target.entityId, before, ctx.actor.userId, ctx.now.getTime())
        : ctx.env.DB.prepare("DELETE FROM ledger_budget WHERE space_id = ? AND account_id = ?").bind(ctx.space.id, target.entityId),
    ],
    result: { undid: target.summary },
    activity: { entityType: BUDGET_ENTITY, entityId: target.entityId, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { undoesSeq: target.seq } },
  };
}

export const getBudgets: ReadTool<{ month: z.ZodOptional<z.ZodString> }> = {
  kind: "read",
  name: "get_budgets",
  title: "Budgets this month",
  description: "Each budgeted category with its monthly budget, what was spent (sub-categories included), what is left and the percentage used, most used first.",
  minRole: "viewer",
  input: { month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe("YYYY-MM; defaults to this month") },
  async run(ctx, input) {
    const month = input.month ?? today(ctx).slice(0, 7);
    const status = await budgetStatus(ctx, month);
    const base = settingsOf(ctx).baseCurrency;
    const sum = (f: (s: (typeof status)[number]) => number) => status.reduce((n, s) => n + f(s), 0);
    return {
      month,
      baseCurrency: base,
      budgets: status.map((s) => ({
        categoryId: s.account.id,
        category: s.chart.path(s.account),
        name: s.account.name,
        budget: formatMinor(s.budget, base),
        spent: formatMinor(s.spent, base),
        remaining: formatMinor(s.budget - s.spent, base),
        percent: Math.round((s.spent / s.budget) * 100),
      })),
      totals: { budget: formatMinor(sum((s) => s.budget), base), spent: formatMinor(sum((s) => s.spent), base) },
    };
  },
};

// ---------------------------------------------------------------------------
// Recurring bills
// ---------------------------------------------------------------------------

type Recurring = {
  id: string;
  space_id: string;
  name: string;
  template: string;
  every: (typeof RECURRENCES)[number];
  next_date: string;
  anchor_day: number;
  remind_days_before: number;
  last_recorded_date: string | null;
  created_by: string;
  created_at: number;
  updated_at: number | null;
  deleted_at: number | null;
};

type Template = EntryInput & { payee?: string | undefined; description?: string | undefined; note?: string | undefined; tags?: string[] | undefined };

async function loadRecurring(ctx: ReadContext, id: string): Promise<Recurring> {
  const row = await ctx.env.DB.prepare("SELECT * FROM ledger_recurring WHERE id = ? AND space_id = ?").bind(id, ctx.space.id).first<Recurring>();
  if (!row) throw new SpaceError("not_found", "Recurring bill not found in this space.");
  return row;
}

function presentRecurring(ctx: ReadContext, chart: Chart, r: Recurring) {
  const tpl = JSON.parse(r.template) as Template;
  const name = (id: string | undefined) => (id && chart.byId.has(id) ? chart.path(chart.get(id)) : id ?? null);
  const days = daysBetween(today(ctx), r.next_date);
  return {
    id: r.id,
    name: r.name,
    kind: tpl.kind ?? "expense",
    amount: tpl.amount ?? null,
    account: name(tpl.account),
    fundingAccount: name(tpl.fundingAccount),
    payee: tpl.payee ?? null,
    every: r.every,
    nextDate: r.next_date,
    dueInDays: days,
    remindDaysBefore: r.remind_days_before,
    lastRecordedDate: r.last_recorded_date,
  };
}

/** Checks a template by building it once, and stores account ids so renames don't break it. */
function normalizeTemplate(ctx: ToolContext, chart: Chart, tpl: Template): Template {
  const spec = specFromInput(ctx, chart, tpl);
  buildLines(ctx, chart, spec);
  if (spec.kind === "expense" || spec.kind === "income") {
    const { items: _items, account: _account, ...rest } = tpl;
    const total = spec.items.reduce((n, i) => n + i.amount, 0);
    return { ...rest, amount: formatMinor(total, spec.currency), fundingAccount: spec.funding.id, ...(spec.items.length === 1 ? { account: spec.items[0]!.account.id } : { items: spec.items.map((i) => ({ account: i.account.id, amount: formatMinor(i.amount, spec.currency), ...(i.memo ? { memo: i.memo } : {}) })) }) };
  }
  if (spec.kind === "transfer") return { ...tpl, amount: formatMinor(spec.amount, spec.currency), account: spec.to.id, fundingAccount: spec.from.id };
  throw new SpaceError("invalid_input", "A recurring bill is an expense, income or transfer; lines are not supported.");
}

const billShape = {
  name: z.string().trim().min(1).max(60).describe("e.g. 房租, Netflix"),
  every: z.enum(RECURRENCES).describe("weekly / monthly / yearly"),
  nextDate: z.iso.date().describe("Next due day, YYYY-MM-DD; monthly bills keep this day of the month"),
  remindDaysBefore: z.number().int().min(0).max(14).default(1).describe("Push this many days before (09:00); 0 = on the day"),
  kind: entryFields.kind,
  amount: entryFields.amount,
  currency: entryFields.currency,
  account: entryFields.account,
  fundingAccount: entryFields.fundingAccount,
  items: entryFields.items,
  payee: entryFields.payee,
  note: entryFields.note,
  tags: entryFields.tags,
};

export const addRecurring: WriteTool<typeof billShape> = {
  kind: "write",
  name: "add_recurring",
  title: "Add a recurring bill",
  description: "A bill that comes back (rent, a subscription, a loan payment): what it records (like add_transaction) and when. Members are reminded before it is due; record_recurring records it in one step.",
  minRole: "member",
  input: billShape,
  async plan(ctx, input): Promise<WritePlan> {
    const chart = await Chart.load(ctx);
    const { name, every, nextDate, remindDaysBefore, ...tpl } = input;
    const template = normalizeTemplate(ctx, chart, tpl);
    const row: Recurring = {
      id: crypto.randomUUID(),
      space_id: ctx.space.id,
      name,
      template: JSON.stringify(template),
      every,
      next_date: nextDate,
      anchor_day: Number(nextDate.slice(8, 10)),
      remind_days_before: remindDaysBefore,
      last_recorded_date: null,
      created_by: ctx.actor.userId,
      created_at: ctx.now.getTime(),
      updated_at: null,
      deleted_at: null,
    };
    return {
      statements: [writeRecurring(ctx, row, true)],
      result: { recurring: presentRecurring(ctx, chart, row) },
      activity: { entityType: RECURRING_ENTITY, entityId: row.id, action: "create", summary: t(ctx).billAdded(ctx.actor.displayName, name), data: { after: row } },
    };
  },
};

function writeRecurring(ctx: ToolContext, r: Recurring, insert = false): D1PreparedStatement {
  if (insert) {
    return ctx.env.DB.prepare(
      "INSERT INTO ledger_recurring (id, space_id, name, template, every, next_date, anchor_day, remind_days_before, last_recorded_date, created_by, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(r.id, r.space_id, r.name, r.template, r.every, r.next_date, r.anchor_day, r.remind_days_before, r.last_recorded_date, r.created_by, r.created_at, r.updated_at, r.deleted_at);
  }
  return ctx.env.DB.prepare(
    "UPDATE ledger_recurring SET name = ?, template = ?, every = ?, next_date = ?, anchor_day = ?, remind_days_before = ?, last_recorded_date = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?",
  ).bind(r.name, r.template, r.every, r.next_date, r.anchor_day, r.remind_days_before, r.last_recorded_date, r.updated_at, r.deleted_at, r.id, r.space_id);
}

function assertCanEditBill(ctx: ToolContext, r: Recurring) {
  if (r.created_by !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) throw new SpaceError("forbidden", "Only admins can change bills someone else added.");
}

const updateBillShape = {
  recurringId: z.string(),
  name: billShape.name.optional(),
  every: billShape.every.optional(),
  nextDate: billShape.nextDate.optional(),
  remindDaysBefore: z.number().int().min(0).max(14).optional(),
  amount: entryFields.amount,
  account: entryFields.account,
  fundingAccount: entryFields.fundingAccount,
  delete: z.boolean().optional().describe("true removes the bill (undo_last brings it back)"),
};

export const updateRecurring: WriteTool<typeof updateBillShape> = {
  kind: "write",
  name: "update_recurring",
  title: "Change or remove a recurring bill",
  description: "Change a recurring bill's name, amount, accounts, schedule or reminder, or remove it with delete: true. Your own need member; someone else's need admin.",
  minRole: "member",
  input: updateBillShape,
  async plan(ctx, input): Promise<WritePlan> {
    const before = await loadRecurring(ctx, input.recurringId);
    if (before.deleted_at) throw new SpaceError("conflict", "That bill is already removed.");
    assertCanEditBill(ctx, before);
    const chart = await Chart.load(ctx);
    let template = JSON.parse(before.template) as Template;
    if (input.amount !== undefined || input.account !== undefined || input.fundingAccount !== undefined) {
      const { items, ...rest } = template;
      template = normalizeTemplate(ctx, chart, {
        ...rest,
        ...(items && input.amount === undefined && input.account === undefined ? { items } : {}),
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
        ...(input.account !== undefined ? { account: input.account } : {}),
        ...(input.fundingAccount !== undefined ? { fundingAccount: input.fundingAccount } : {}),
      });
    }
    const after: Recurring = {
      ...before,
      name: input.name ?? before.name,
      every: input.every ?? before.every,
      next_date: input.nextDate ?? before.next_date,
      anchor_day: input.nextDate ? Number(input.nextDate.slice(8, 10)) : before.anchor_day,
      remind_days_before: input.remindDaysBefore ?? before.remind_days_before,
      template: JSON.stringify(template),
      updated_at: ctx.now.getTime(),
      deleted_at: input.delete ? ctx.now.getTime() : null,
    };
    return {
      statements: [writeRecurring(ctx, after)],
      result: input.delete ? { removed: before.name } : { recurring: presentRecurring(ctx, chart, after) },
      activity: {
        entityType: RECURRING_ENTITY,
        entityId: before.id,
        action: input.delete ? "delete" : "update",
        summary: (input.delete ? t(ctx).billRemoved : t(ctx).billChanged)(ctx.actor.displayName, before.name),
        data: { before, after },
      },
    };
  },
};

export const listRecurring: ReadTool<Record<string, never>> = {
  kind: "read",
  name: "list_recurring",
  title: "List recurring bills",
  description: "Recurring bills, the soonest due first, with what each records and how many days until it is due (negative = overdue).",
  minRole: "viewer",
  input: {},
  async run(ctx) {
    const chart = await Chart.load(ctx);
    const rows = await ctx.env.DB.prepare("SELECT * FROM ledger_recurring WHERE space_id = ? AND deleted_at IS NULL ORDER BY next_date, name").bind(ctx.space.id).all<Recurring>();
    return { recurring: rows.results.map((r) => presentRecurring(ctx, chart, r)) };
  },
};

const recordShape = {
  recurringId: z.string(),
  date: z.iso.date().optional().describe("Day it was paid; defaults to the due day (or today if that is in the future)"),
  amount: decimal("This time's amount, when it differs (e.g. a utility bill)").optional(),
};

export const recordRecurring: WriteTool<typeof recordShape> = {
  kind: "write",
  name: "record_recurring",
  title: "Record a recurring bill",
  description: "Record the due occurrence of a recurring bill as a transaction (optionally with this time's amount) and move it to its next due day. undo_last reverts both.",
  minRole: "member",
  input: recordShape,
  async plan(ctx, input): Promise<WritePlan> {
    const bill = await loadRecurring(ctx, input.recurringId);
    if (bill.deleted_at) throw new SpaceError("conflict", "That bill is removed.");
    const chart = await Chart.load(ctx);
    const tpl = JSON.parse(bill.template) as Template;
    const spec = specFromInput(ctx, chart, { ...tpl, ...(input.amount !== undefined ? { amount: input.amount, items: undefined } : {}), ...(input.amount !== undefined && tpl.items ? { account: tpl.items[0]!.account } : {}) });
    const built = buildLines(ctx, chart, spec);
    const date = input.date ?? (bill.next_date > today(ctx) ? today(ctx) : bill.next_date);
    const txn = newTxn(ctx, spec.kind, { date, payee: tpl.payee ?? bill.name, description: tpl.description ?? null, note: tpl.note ?? null, tags: tpl.tags ?? [] });
    const entry: Entry = { txn, lines: built.lines };
    const after: Recurring = { ...bill, next_date: nextOccurrence(bill.next_date, bill.every, bill.anchor_day), last_recorded_date: date, updated_at: ctx.now.getTime() };
    const created = createActivity(ctx, chart, entry);
    return {
      statements: [...built.extra, insertTxn(ctx.env, txn), insertLines(ctx.env, ctx.space.id, [{ txnId: txn.id, lines: built.lines }]), writeRecurring(ctx, after)],
      result: { transaction: presentEntry(ctx, chart, entry, await memberNames(ctx)), nextDate: after.next_date },
      activity: { ...created, entityType: RECURRING_ENTITY, entityId: bill.id, action: "record", data: { before: bill, after: snapshot(entry) } },
    };
  },
};

/** undo_last for bills: added → removed, changed/removed → restored, recorded → transaction deleted and the due day put back. */
export async function undoRecurring(ctx: ToolContext, target: { seq: number; action: string; entityId: string; summary: string; data: string }): Promise<WritePlan> {
  const data = JSON.parse(target.data) as { before?: Recurring; after?: Recurring | Entry };
  const current = await loadRecurring(ctx, target.entityId);
  assertCanEditBill(ctx, current);
  const statements: D1PreparedStatement[] = [];
  if (target.action === "create") statements.push(writeRecurring(ctx, { ...current, deleted_at: ctx.now.getTime(), updated_at: ctx.now.getTime() }));
  else if (target.action === "record" && data.before && data.after && "txn" in data.after) {
    statements.push(writeRecurring(ctx, { ...data.before, updated_at: ctx.now.getTime() }));
    statements.push(ctx.env.DB.prepare("UPDATE ledger_txn SET deleted_at = ?, updated_at = ? WHERE id = ? AND space_id = ?").bind(ctx.now.getTime(), ctx.now.getTime(), data.after.txn.id, ctx.space.id));
  } else if (data.before) statements.push(writeRecurring(ctx, { ...data.before, updated_at: ctx.now.getTime() }));
  else throw new SpaceError("nothing_to_undo", "That change cannot be undone.");
  return {
    statements,
    result: { undid: target.summary },
    activity: { entityType: RECURRING_ENTITY, entityId: target.entityId, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { undoesSeq: target.seq } },
  };
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

const BILL_REMIND_AT = "09:00";
const BUDGET_STEPS = [80, 100] as const;

const remindText = {
  "zh-CN": {
    bill: (name: string, days: number, money: string | null) => `${days === 0 ? "今天" : days === 1 ? "明天" : `${days} 天后`}要交${name}${money ? ` ${money}` : ""}`,
    billBody: "打开账本一键记账，或告诉 agent「记一下」。",
    budget: (name: string, pct: number) => (pct >= 100 ? `${name}本月已超预算` : `${name}本月预算已用 ${pct}%`),
    budgetBody: (spent: string, budget: string) => `已花 ${spent}，预算 ${budget}`,
  },
  en: {
    bill: (name: string, days: number, money: string | null) => `${name}${money ? ` (${money})` : ""} is due ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`,
    billBody: "Open the ledger to record it in one tap, or ask your agent.",
    budget: (name: string, pct: number) => (pct >= 100 ? `${name} is over budget this month` : `${name}: ${pct}% of this month's budget used`),
    budgetBody: (spent: string, budget: string) => `Spent ${spent} of ${budget}`,
  },
};

export async function planningReminders(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]> {
  const out: ReminderDue[] = [];
  const tx = remindText[ctx.space.locale];
  const base = settingsOf(ctx).baseCurrency;
  const tz = ctx.space.timezone;
  const day = today(ctx);

  // Bills: at 09:00, remindDaysBefore days before they are due.
  const bills = await ctx.env.DB.prepare("SELECT * FROM ledger_recurring WHERE space_id = ? AND deleted_at IS NULL AND next_date <= ?").bind(ctx.space.id, addDays(day, 15)).all<Recurring>();
  for (const bill of bills.results) {
    const remindOn = addDays(bill.next_date, -bill.remind_days_before);
    const dueAt = parseSpaceTime(`${remindOn}T${BILL_REMIND_AT}`, tz);
    if (!dueAt || dueAt.getTime() <= window.from.getTime() || dueAt.getTime() > window.to.getTime()) continue;
    const tpl = JSON.parse(bill.template) as Template;
    let money: string | null = null;
    if (tpl.amount) {
      try {
        money = displayMoney(parseAmount(tpl.amount, tpl.currency ?? base, "amount"), tpl.currency ?? base);
      } catch {
        money = null;
      }
    }
    out.push({ key: `bill:${bill.id}:${bill.next_date}`, kind: "bill", dueAt, title: tx.bill(bill.name, bill.remind_days_before, money), body: tx.billBody, url: `/spaces/${ctx.space.id}?bill=${bill.id}` });
  }

  // Budgets: once per category, month and step, the first sweep that sees it crossed.
  const status = await budgetStatus(ctx, day.slice(0, 7));
  for (const s of status) {
    const pct = Math.floor((s.spent / s.budget) * 100);
    const step = [...BUDGET_STEPS].reverse().find((p) => pct >= p);
    if (!step) continue;
    out.push({
      key: `budget:${s.account.id}:${day.slice(0, 7)}:${step}`,
      kind: "budget",
      dueAt: window.to,
      title: tx.budget(s.account.name, step === 100 ? pct : step),
      body: tx.budgetBody(displayMoney(s.spent, base), displayMoney(s.budget, base)),
      url: `/spaces/${ctx.space.id}/reports`,
    });
  }
  return out;
}
