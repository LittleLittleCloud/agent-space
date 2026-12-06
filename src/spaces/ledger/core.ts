import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { formatSpaceTime } from "../../lib/time";
import { SpaceError } from "../../platform/errors";
import type { ReadContext, SpaceRecord } from "../../platform/space-type";
import { ACCOUNT_TYPES, type AccountType } from "./schema";
import { ledgerSettings, type LedgerSettings } from "./settings";

export function settingsOf(ctx: { space: SpaceRecord }): LedgerSettings {
  return ledgerSettings.parse(ctx.space.settings);
}

/** Today in the space's time zone, YYYY-MM-DD. */
export function today(ctx: ReadContext): string {
  return formatSpaceTime(ctx.now, ctx.space.timezone).slice(0, 10);
}

export const TYPE_LABELS: Record<Locale, Record<AccountType, string>> = {
  "zh-CN": { asset: "资产", liability: "负债", income: "收入", expense: "支出", equity: "权益" },
  en: { asset: "Assets", liability: "Liabilities", income: "Income", expense: "Expenses", equity: "Equity" },
};

/** Balances people expect to see as positive: what you own, owe, earned, spent. */
export function normalSign(type: AccountType): 1 | -1 {
  return type === "asset" || type === "expense" ? 1 : -1;
}

/** Activity lines and pushes, written in the space's language (they are shared). */
export const text = {
  "zh-CN": {
    expense: (who: string, what: string) => `${who} 记了一笔支出：${what}`,
    income: (who: string, what: string) => `${who} 记了一笔收入：${what}`,
    transfer: (who: string, what: string) => `${who} 记了一笔转账：${what}`,
    journal: (who: string, what: string) => `${who} 记了一笔凭证：${what}`,
    opening: (who: string, what: string) => `${who} 记了期初余额：${what}`,
    updated: (who: string, what: string) => `${who} 修改了一笔账：${what}`,
    deleted: (who: string, what: string) => `${who} 删除了一笔账：${what}`,
    undone: (who: string, what: string) => `${who} 撤销了：${what}`,
    accountCreated: (who: string, path: string) => `${who} 新建了账户 ${path}`,
    accountUpdated: (who: string, path: string) => `${who} 修改了账户 ${path}`,
    accountArchived: (who: string, path: string) => `${who} 归档了账户 ${path}`,
    settings: (who: string) => `${who} 更新了账本设置`,
    withOpening: (money: string) => `，期初 ${money}`,
    attached: (who: string, what: string) => `${who} 给一笔账加了附件：${what}`,
    imported: (who: string, n: number) => `${who} 导入了 ${n} 笔历史账目`,
    budgetSet: (who: string, path: string, money: string) => `${who} 把 ${path} 的月预算设为 ${money}`,
    reconciled: (who: string, path: string, date: string) => `${who} 对账：${path} 在 ${date} 的余额相符`,
    reconcileOff: (who: string, path: string, date: string, diff: string) => `${who} 对账：${path} 在 ${date} 差 ${diff}`,
    budgetRemoved: (who: string, path: string) => `${who} 取消了 ${path} 的月预算`,
    billAdded: (who: string, name: string) => `${who} 添加了定期账单：${name}`,
    billChanged: (who: string, name: string) => `${who} 修改了定期账单：${name}`,
    billRemoved: (who: string, name: string) => `${who} 删除了定期账单：${name}`,
    merged: (who: string, from: string, into: string) => `${who} 把账户 ${from} 合并到 ${into}`,
    detached: (who: string, what: string) => `${who} 删除了一笔账的附件：${what}`,
    withReceipt: "，附小票",
    listSep: "、",
  },
  en: {
    expense: (who: string, what: string) => `${who} recorded an expense: ${what}`,
    income: (who: string, what: string) => `${who} recorded income: ${what}`,
    transfer: (who: string, what: string) => `${who} recorded a transfer: ${what}`,
    journal: (who: string, what: string) => `${who} recorded a journal entry: ${what}`,
    opening: (who: string, what: string) => `${who} recorded an opening balance: ${what}`,
    updated: (who: string, what: string) => `${who} edited a transaction: ${what}`,
    deleted: (who: string, what: string) => `${who} deleted a transaction: ${what}`,
    undone: (who: string, what: string) => `${who} undid: ${what}`,
    accountCreated: (who: string, path: string) => `${who} created the account ${path}`,
    accountUpdated: (who: string, path: string) => `${who} changed the account ${path}`,
    accountArchived: (who: string, path: string) => `${who} archived the account ${path}`,
    settings: (who: string) => `${who} updated the ledger settings`,
    withOpening: (money: string) => `, opening balance ${money}`,
    attached: (who: string, what: string) => `${who} attached a file to a transaction: ${what}`,
    imported: (who: string, n: number) => `${who} imported ${n} past ${n === 1 ? "transaction" : "transactions"}`,
    budgetSet: (who: string, path: string, money: string) => `${who} set the monthly budget of ${path} to ${money}`,
    reconciled: (who: string, path: string, date: string) => `${who} reconciled ${path} on ${date}: it matches`,
    reconcileOff: (who: string, path: string, date: string, diff: string) => `${who} reconciled ${path} on ${date}: off by ${diff}`,
    budgetRemoved: (who: string, path: string) => `${who} removed the monthly budget of ${path}`,
    billAdded: (who: string, name: string) => `${who} added a recurring bill: ${name}`,
    billChanged: (who: string, name: string) => `${who} changed a recurring bill: ${name}`,
    billRemoved: (who: string, name: string) => `${who} removed a recurring bill: ${name}`,
    merged: (who: string, from: string, into: string) => `${who} merged the account ${from} into ${into}`,
    detached: (who: string, what: string) => `${who} removed a file from a transaction: ${what}`,
    withReceipt: ", receipt attached",
    listSep: ", ",
  },
};

export function t(ctx: { space: SpaceRecord }) {
  return text[ctx.space.locale];
}

export type Account = {
  id: string;
  spaceId: string;
  parentId: string | null;
  type: AccountType;
  name: string;
  currency: string;
  sort: number;
  note: string | null;
  archivedAt: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number | null;
};

type AccountRow = {
  id: string;
  space_id: string;
  parent_id: string | null;
  type: AccountType;
  name: string;
  currency: string;
  sort: number;
  note: string | null;
  archived_at: number | null;
  created_by: string;
  created_at: number;
  updated_at: number | null;
};

const fromRow = (r: AccountRow): Account => ({
  id: r.id,
  spaceId: r.space_id,
  parentId: r.parent_id,
  type: r.type,
  name: r.name,
  currency: r.currency,
  sort: r.sort,
  note: r.note,
  archivedAt: r.archived_at,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** The whole chart of accounts with path helpers. Small (dozens of rows), so it is loaded whole. */
export class Chart {
  readonly byId: Map<string, Account>;
  constructor(
    readonly accounts: Account[],
    readonly locale: Locale,
  ) {
    this.byId = new Map(accounts.map((a) => [a.id, a]));
  }

  static async load(ctx: { env: Env; space: SpaceRecord }): Promise<Chart> {
    const rows = await ctx.env.DB.prepare("SELECT * FROM ledger_account WHERE space_id = ? ORDER BY type, sort, name").bind(ctx.space.id).all<AccountRow>();
    return new Chart(rows.results.map(fromRow), ctx.space.locale);
  }

  get(id: string): Account {
    const account = this.byId.get(id);
    if (!account) throw new SpaceError("not_found", `Account ${id} not found in this space.`);
    return account;
  }

  /** Names from the top, without the type: ["信用卡", "招行"]. */
  names(account: Account): string[] {
    const names: string[] = [];
    let current: Account | undefined = account;
    for (let depth = 0; current && depth < 20; depth++) {
      names.unshift(current.name);
      current = current.parentId ? this.byId.get(current.parentId) : undefined;
    }
    return names;
  }

  /** "负债:信用卡:招行". */
  path(account: Account): string {
    return [TYPE_LABELS[this.locale][account.type], ...this.names(account)].join(":");
  }

  /** The account and everything under it. */
  subtree(id: string): Set<string> {
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of this.accounts) {
        if (a.parentId && ids.has(a.parentId) && !ids.has(a.id)) {
          ids.add(a.id);
          grew = true;
        }
      }
    }
    return ids;
  }

  /**
   * Finds an account from what an agent or person typed: an id, a full path
   * ("支出:餐饮:午餐", "expense:Dining", the type prefix optional) or a unique
   * name at any depth. Never creates one.
   */
  resolve(ref: string, options: { types?: readonly AccountType[]; field?: string } = {}): Account {
    const field = options.field ?? "account";
    const byId = this.byId.get(ref.trim());
    if (byId) return this.check(byId, options.types, field);
    const segments = ref
      .split(/[:：/]/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!segments.length) throw new SpaceError("invalid_input", `${field} is empty.`);
    let type: AccountType | undefined;
    const head = segments[0]!;
    for (const candidate of ACCOUNT_TYPES) {
      const labels = [candidate, TYPE_LABELS.en[candidate].toLowerCase(), TYPE_LABELS["zh-CN"][candidate]];
      if (labels.includes(head) && segments.length > 1) type = candidate;
    }
    const rest = type ? segments.slice(1) : segments;
    const active = this.accounts.filter((a) => (!type || a.type === type) && (!options.types || options.types.includes(a.type)));
    const matches = active.filter((a) => {
      const names = this.names(a).map((n) => n.toLowerCase());
      // A full path from the top, or a tail of one ("招行" or "信用卡:招行").
      return names.length >= rest.length && names.slice(names.length - rest.length).join(":") === rest.join(":");
    });
    const exact = matches.filter((a) => this.names(a).length === rest.length);
    const pool = exact.length === 1 ? exact : matches;
    const unarchived = pool.filter((a) => a.archivedAt === null);
    const found = unarchived.length === 1 ? unarchived : pool;
    if (found.length === 1) return this.check(found[0]!, options.types, field);
    if (found.length > 1) {
      throw new SpaceError("invalid_input", `${field} "${ref}" matches several accounts; pass the full path or the id.`, {
        reason: "ambiguous_account",
        candidates: found.map((a) => ({ id: a.id, path: this.path(a) })),
      });
    }
    const wrongType = options.types ? this.accounts.filter((a) => this.names(a).map((n) => n.toLowerCase()).join(":").endsWith(rest.join(":"))) : [];
    throw new SpaceError(
      "invalid_input",
      wrongType.length
        ? `${field} "${ref}" is ${wrongType.map((a) => this.path(a)).join(", ")}, which can't be used here (expected ${options.types!.join(" or ")}).`
        : `No account matches ${field} "${ref}". list_accounts shows them; create_account adds one.`,
      { reason: wrongType.length ? "wrong_account_type" : "unknown_account" },
    );
  }

  private check(account: Account, types: readonly AccountType[] | undefined, field: string): Account {
    if (types && !types.includes(account.type)) {
      throw new SpaceError("invalid_input", `${field} ${this.path(account)} is ${account.type}; expected ${types.join(" or ")}.`, { reason: "wrong_account_type" });
    }
    return account;
  }
}

/** userId → display name in this space (members who left keep their id). */
export async function memberNames(ctx: { env: Env; space: SpaceRecord }): Promise<Map<string, string>> {
  const rows = await ctx.env.DB.prepare("SELECT user_id, display_name FROM membership WHERE space_id = ?").bind(ctx.space.id).all<{ user_id: string; display_name: string }>();
  return new Map(rows.results.map((r) => [r.user_id, r.display_name]));
}
