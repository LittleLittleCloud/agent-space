import type { Localized } from "../../i18n";

/** Web strings of the ledger type, served to the browser as `types.ledger.*`. */
export const ledgerUiMessages: Localized<Record<string, string>> = {
  "zh-CN": {
    "view.transactions": "流水",
    "view.accounts": "账户",
    "view.reports": "报表",
  },
  en: {
    "view.transactions": "Transactions",
    "view.accounts": "Accounts",
    "view.reports": "Reports",
  },
};
