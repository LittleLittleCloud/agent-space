import * as z from "zod/v4";

export const currencyCode = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "A three-letter currency code such as CNY or USD"));

/** Settings of a ledger space, stored as JSON on the platform's space row. */
export const ledgerSettings = z.object({
  /** Reports, balance checks and net worth are in this currency. Fixed once the ledger has transactions. */
  baseCurrency: currencyCode.default("CNY"),
  /** Each member's default payment account (userId → account id), used when they don't say how they paid. */
  defaultAccounts: z.record(z.string(), z.string()).default({}),
  /** Push a notification for a single transaction at or above this amount (base currency). Unset: never. */
  notifyMinAmount: z.string().regex(/^\d+(\.\d+)?$/).optional(),
  /** The evening "today's spending" push. */
  dailySummary: z.boolean().default(true),
  dailySummaryTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("21:00"),
});
export type LedgerSettings = z.infer<typeof ledgerSettings>;
