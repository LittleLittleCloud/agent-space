import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const ACCOUNT_TYPES = ["asset", "liability", "income", "expense", "equity"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/** How a transaction was entered; the shortcut forms expand into lines in plan(). */
export const TXN_KINDS = ["expense", "income", "transfer", "journal", "opening"] as const;
export type TxnKind = (typeof TXN_KINDS)[number];

/**
 * Chart of accounts. Accounts form a tree per type (parent_id); a child has its
 * parent's type. Asset and liability accounts hold one currency; income and
 * expense accounts take lines in any currency and report in the base currency.
 * Accounts with lines are archived, never deleted.
 */
export const ledgerAccount = sqliteTable(
  "ledger_account",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    parentId: text("parent_id"),
    type: text("type", { enum: ACCOUNT_TYPES }).notNull(),
    name: text("name").notNull(),
    currency: text("currency").notNull(),
    sort: integer("sort").notNull().default(0),
    note: text("note"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("ledger_account_space_idx").on(t.spaceId, t.type)],
);

/**
 * One transaction (凭证). Its lines are in ledger_line; soft-deleting the
 * transaction hides its lines too. `date` is the local day in the space's time
 * zone, `time` an optional local HH:MM.
 */
export const ledgerTxn = sqliteTable(
  "ledger_txn",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    kind: text("kind", { enum: TXN_KINDS }).notNull(),
    date: text("date").notNull(),
    time: text("time"),
    payee: text("payee"),
    description: text("description"),
    note: text("note"),
    /** JSON array of strings. */
    tags: text("tags").notNull().default("[]"),
    /** Set by import_transactions to skip rows already imported. */
    importKey: text("import_key"),
    createdBy: text("created_by").notNull(),
    createdVia: text("created_via").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedBy: text("updated_by"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("ledger_txn_space_date_idx").on(t.spaceId, t.date),
    uniqueIndex("ledger_txn_import_key_idx").on(t.spaceId, t.importKey).where(sql`import_key IS NOT NULL`),
  ],
);

/**
 * One line (分录): a signed amount on one account, debit positive. `amount` is
 * in `currency`'s minor units; `base_amount` is the same value in the space's
 * base currency at the rate of the day it was entered. Every transaction's
 * base amounts sum to zero.
 */
export const ledgerLine = sqliteTable(
  "ledger_line",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    txnId: text("txn_id").notNull(),
    idx: integer("idx").notNull(),
    accountId: text("account_id").notNull(),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    baseAmount: integer("base_amount").notNull(),
    memo: text("memo"),
  },
  (t) => [index("ledger_line_account_idx").on(t.spaceId, t.accountId), index("ledger_line_txn_idx").on(t.txnId)],
);

/** A monthly spending budget for one expense category (its sub-categories included), in base minor units. */
export const ledgerBudget = sqliteTable(
  "ledger_budget",
  {
    spaceId: text("space_id").notNull(),
    accountId: text("account_id").notNull(),
    amount: integer("amount").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.accountId] })],
);

export const RECURRENCES = ["weekly", "monthly", "yearly"] as const;

/**
 * A bill that comes back (rent, a subscription): an add_transaction template,
 * when it repeats and the next day it is due. Recording an occurrence moves
 * next_date on; members are reminded before it.
 */
export const ledgerRecurring = sqliteTable(
  "ledger_recurring",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    name: text("name").notNull(),
    /** JSON: add_transaction input (kind, amount, account, fundingAccount, payee, tags, …). */
    template: text("template").notNull(),
    every: text("every", { enum: RECURRENCES }).notNull(),
    nextDate: text("next_date").notNull(),
    /** Day of the month (or year) it falls on, so the 31st comes back after a short month. */
    anchorDay: integer("anchor_day").notNull(),
    remindDaysBefore: integer("remind_days_before").notNull().default(1),
    lastRecordedDate: text("last_recorded_date"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("ledger_recurring_space_next_idx").on(t.spaceId, t.nextDate)],
);

/**
 * A balance assertion (对账): "this account held X at the end of that day",
 * typed from a bank app or statement. Checked again on every read, so a
 * later edit that breaks it shows up.
 */
export const ledgerAssertion = sqliteTable(
  "ledger_assertion",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    accountId: text("account_id").notNull(),
    date: text("date").notNull(),
    /** As people read it (what you hold, or owe), in the account's minor units. */
    amount: integer("amount").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("ledger_assertion_account_idx").on(t.spaceId, t.accountId, t.date)],
);
