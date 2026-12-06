import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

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
