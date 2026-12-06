import { and, desc, eq, inArray } from "drizzle-orm";

import { activity } from "../../db/schema";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { defineSpaceType, releaseBlobs, restoreBlobs, type WritePlan, type WriteTool } from "../../platform/space-type";
import { addAttachment, getAttachment, getUploadPage, ref, removeAttachment, undoAttachmentChange } from "./attachments";
import { ACCOUNT_ENTITY, createAccount, getBalances, initLedger, listAccounts, setLedgerSettings, undoAccountChange, updateAccount } from "./account-tools";
import { IMPORT_ENTITY, importTransactions, MERGE_ENTITY, mergeAccounts, undoImport, undoMerge } from "./bulk";
import { Chart, memberNames, t } from "./core";
import { ASSERTION_ENTITY, assertBalance, exportLedger, listAssertions, undoAssertion } from "./reconcile";
import { addRecurring, BUDGET_ENTITY, getBudgets, listRecurring, RECURRING_ENTITY, recordRecurring, setBudget, undoBudget, undoRecurring, updateRecurring } from "./planning";
import { assertCanEdit, describe, type Entry, loadEntry, presentEntry, snapshot, TXN_ENTITY } from "./entries";
import { LEDGER_REMINDER_KINDS, ledgerReminders, report } from "./report";
import { ledgerSettings } from "./settings";
import { addTransaction, deletePlan, deleteTransaction, getTransaction, listTransactions, restoreStatements, updateTransaction } from "./txn-tools";
import { ledgerUiMessages } from "./ui-messages";

export { ledgerSettings } from "./settings";

const UNDOABLE = [TXN_ENTITY, ACCOUNT_ENTITY, IMPORT_ENTITY, MERGE_ENTITY, BUDGET_ENTITY, RECURRING_ENTITY, ASSERTION_ENTITY];

const undoLast: WriteTool<Record<string, never>> = {
  kind: "write",
  name: "undo_last",
  title: "Undo my last change",
  description: "Revert the caller's own most recent change in this ledger (a transaction recorded, edited or deleted, or an account created or changed). Repeating it walks further back.",
  minRole: "member",
  destructive: true,
  input: {},
  async plan(ctx): Promise<WritePlan> {
    const recent = await ctx.db
      .select({ seq: activity.seq, action: activity.action, entityType: activity.entityType, entityId: activity.entityId, summary: activity.summary, data: activity.data })
      .from(activity)
      .where(and(eq(activity.spaceId, ctx.space.id), eq(activity.actorUserId, ctx.actor.userId), inArray(activity.entityType, UNDOABLE)))
      .orderBy(desc(activity.seq))
      .limit(50);
    const undone = new Set<number>();
    for (const row of recent) {
      const data = JSON.parse(row.data) as { undoesSeq?: number };
      if (row.action === "undo" && data.undoesSeq !== undefined) undone.add(data.undoesSeq);
    }
    const target = recent.find((row) => row.action !== "undo" && !undone.has(row.seq));
    if (!target) throw new SpaceError("nothing_to_undo", "You have no recent changes to undo in this ledger.");
    if (target.entityType === ACCOUNT_ENTITY) return undoAccountChange(ctx, target);
    if (target.entityType === IMPORT_ENTITY) return undoImport(ctx, target);
    if (target.entityType === BUDGET_ENTITY) return undoBudget(ctx, target);
    if (target.entityType === ASSERTION_ENTITY) return undoAssertion(ctx, target);
    if (target.entityType === RECURRING_ENTITY) return undoRecurring(ctx, target);
    if (target.entityType === MERGE_ENTITY) {
      if (!hasRole(ctx.actor.role, "admin")) throw new SpaceError("forbidden", "Only admins can undo a merge.");
      return undoMerge(ctx, target);
    }
    if (target.action === "attach" || target.action === "detach") return undoAttachmentChange(ctx, target);

    const chart = await Chart.load(ctx);
    const current = await loadEntry(ctx, target.entityId);
    const data = JSON.parse(target.data) as { before?: Entry };
    let restored: Entry;
    if (target.action === "create") {
      if (current.txn.deletedAt) throw new SpaceError("nothing_to_undo", "That transaction is already deleted.");
      restored = { ...current, txn: { ...current.txn, deletedAt: ctx.now.getTime(), updatedBy: ctx.actor.userId, updatedAt: ctx.now.getTime() } };
      const plan = deletePlan(ctx, chart, current, restored, releaseBlobs(ctx, ref(current.txn.id)));
      return { ...plan, result: { undid: target.summary }, activity: { ...plan.activity, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { ...plan.activity.data, undoesSeq: target.seq } } };
    }
    if (!data.before) throw new SpaceError("nothing_to_undo", "That change cannot be undone.");
    assertCanEdit(ctx, current.txn);
    restored = { txn: { ...data.before.txn, updatedBy: ctx.actor.userId, updatedAt: ctx.now.getTime() }, lines: data.before.lines };
    // Bringing a deleted transaction back brings its receipts back too.
    const revive = current.txn.deletedAt !== null && restored.txn.deletedAt === null ? restoreBlobs(ctx, ref(current.txn.id)) : [];
    const bury = current.txn.deletedAt === null && restored.txn.deletedAt !== null ? releaseBlobs(ctx, ref(current.txn.id)) : [];
    return {
      statements: [...restoreStatements(ctx, restored), ...revive, ...bury],
      result: { undid: target.summary, transaction: presentEntry(ctx, chart, restored, await memberNames(ctx)) },
      activity: {
        entityType: TXN_ENTITY,
        entityId: current.txn.id,
        action: "undo",
        summary: t(ctx).undone(ctx.actor.displayName, target.summary),
        data: { before: snapshot(current), after: snapshot(restored), undoesSeq: target.seq },
      },
    };
  },
};

export const ledgerSpace = defineSpaceType({
  id: "ledger",
  displayName: { en: "Household ledger", "zh-CN": "记账本" },
  description: {
    en: "A shared household ledger: snap a receipt to your agent and it's recorded, split by category. Double-entry underneath, so balances, net worth and reports add up.",
    "zh-CN": "家庭共用的账本：购物后把小票发给 agent 就记好了，按分类拆开。底层是复式记账，余额、净资产和报表都对得上。",
  },
  uiMessages: ledgerUiMessages,
  webViews: ["transactions", "accounts", "reports"],
  blobs: { kinds: ["image", "document"] },
  agentGuide: [
    "One space is one shared ledger, mostly for spending. Every member records through their own agent; everyone sees the same books.",
    "Receipts (the main use): when the user sends a receipt or invoice photo, record one expense: merchant → payee, day → date (today if unreadable, and say so), amount actually paid → amount, line items merged by existing expense category → items (product names in memo), the photo → receipt. Payment method from the receipt's payment line (WeChat, Alipay, card last 4 digits) → fundingAccount, else the member's default. Discounts and rounding: spread over items or add a negative item so items add up to what was paid. Never guess an unreadable amount; ask.",
    "duplicate_receipt: tell the user when that receipt was already recorded; only if they confirm it's another purchase, retry with allowDuplicate: true. If you can't pass the image inline, get_upload_page gives the user a link.",
    "Speech → add_transaction: 'lunch 35, WeChat' / '午饭 35 微信' → kind expense, amount \"35\", account 支出:餐饮, fundingAccount 资产:微信. When they don't say how they paid, leave fundingAccount out: the member's default account is used (if there is none you get funding_account_required; ask).",
    "Accounts: pass an id, a full path (支出:餐饮) or a unique name (招行). ambiguous_account lists candidates: ask or pick the right path; never invent accounts, but offer create_account when a category is genuinely missing.",
    "Amounts are decimal strings (\"35.5\"); convert words like 三十五块五 yourself. Foreign currency: pass currency plus rate or baseAmount (rate_required otherwise).",
    "Several categories in one purchase → items [{ account, amount, memo }] with one fundingAccount; they must add up to what was paid (items_mismatch otherwise). Refunds, reimbursements and anything unusual → lines (signed, debit positive); unbalanced reports the difference.",
    "Transfers between own accounts (paying off a card, topping up WeChat) → kind transfer, account = to, fundingAccount = from. Not income or spending.",
    "Tags mark who or what it was for (宝宝, 旅行); there is no per-member split.",
    "After every write, repeat the stored transaction back (amount, category, account). Corrections → update_transaction (amount or account alone for a simple one, items to re-split); mistakes → undo_last.",
    "'How much did we spend this month', 'where does the money go', 'compared with last month' → report (categories with shares, monthly trend, net worth); balances of accounts → get_balances; finding past transactions → list_transactions.",
    "Moving from another app or a bank/WeChat/Alipay export: convert rows to import_transactions (importKey from the source's transaction id; dryRun first, then the real call with a clientRequestId). Duplicates are skipped; undo_last reverts the import. Two accounts that are really one → merge_accounts (admins).",
    "Budgets: 'budget 2000 a month for dining' → set_budget (admins); 'how are we doing on budget' → get_budgets. Bills that come back (rent, subscriptions) → add_recurring (resolve nextDate with localNow); when one is paid → record_recurring (amount when it differs this time); list_recurring shows what's coming.",
    "Reconciling: 'the bank app says 148,200' / '招行信用卡账单 5286.90' → assert_balance (account, balance as shown, date); report ok or the difference and help find it with list_transactions. 'Give me a spreadsheet / Beancount file' → export_ledger.",
    "Pass a fresh clientRequestId (UUID) on each write so retries never double-record.",
  ].join("\n"),
  settingsSchema: ledgerSettings,
  tools: [
    addTransaction, updateTransaction, deleteTransaction, undoLast, listTransactions, getTransaction,
    listAccounts, createAccount, updateAccount, mergeAccounts, getBalances, importTransactions,
    addAttachment, removeAttachment, getAttachment, getUploadPage,
    setLedgerSettings, report,
    setBudget, getBudgets, addRecurring, updateRecurring, listRecurring, recordRecurring,
    assertBalance, listAssertions, exportLedger,
  ],
  reminders: ledgerReminders,
  reminderKinds: LEDGER_REMINDER_KINDS,
  initSpaceData: initLedger,
  deleteSpaceData: (env, spaceId) => [
    env.DB.prepare("DELETE FROM ledger_assertion WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM ledger_budget WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM ledger_recurring WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM ledger_line WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM ledger_txn WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM ledger_account WHERE space_id = ?").bind(spaceId),
  ],
});

export { describe };
