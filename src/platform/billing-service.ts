/**
 * The calls from this app to the shared billing service, over a Service Binding.
 * A copy of the service's own definitions: change them there first, then here.
 *
 * A deployment that binds BILLING reports what its spaces used and leaves prices, credit and bills to
 * billing (src/platform/shared-billing.ts): one balance per user, shared by every product. Without it
 * this app does it all (src/platform/billing.ts).
 */

/** Whole millionths of a US dollar. */
export type Money = number;

/** The products that report each space's usage per day. */
export type Service = "agentspace" | "feed" | "machine";

/** What a space's day can report. */
export type DailyMeter =
  | "code_versions"
  | "runs"
  | "run_ms"
  | "fetches"
  | "state_writes"
  | "storage_byte_days"
  | "image_transforms"
  | "machine_calls"
  | "machine_call_seconds"
  | "machine_do_messages"
  | "machine_do_seconds"
  | "desktop_seconds";

export type ReportDayInput = {
  service: Service;
  /** UTC, as YYYY-MM-DD. */
  day: string;
  /** At most 500, each once. */
  spaces: { spaceId: string; ownerUserId: string; usage: { meter: DailyMeter; quantity: number }[] }[];
};

/** `meter` is a string: a bill also holds what other products reported. */
export type SharedBill = {
  month: string;
  total: Money;
  /** Today's. Charged per `per` units; gb_month: a GB (10^9 bytes) stored for every day of its month. */
  prices: { meter: string; model?: string; micros: Money; per: number | "gb_month" }[];
  lines: { service: string; spaceId: string | null; usage: { meter: string; model?: string; quantity: number; amount: Money }[]; amount: Money }[];
  /** Everything ever added to or taken from the balance other than by usage, oldest first. */
  credits: { kind: "grant" | "topup" | "adjustment"; amount: Money; note: string; at: number }[];
};

/**
 * A user's plan for one product. On free, this app's own limits apply (src/platform/plans.ts) and nothing is charged. On pro, usage
 * comes out of the month's allowance (UTC), then out of the balance.
 */
export type Plan = { plan: "free" } | { plan: "pro"; allowance: Money; used: Money; available: Money };

/** What a user pays for one product. */
export type Payments = {
  /** null on Free, and on a Pro that nobody pays for. */
  subscription: {
    interval: "month" | "year";
    /** Unix milliseconds: when it renews, or ends if `ends`. */
    until: number;
    ends: boolean;
    /** The renewal could not be paid: Pro goes on for a few days, then stops. */
    pastDue: boolean;
  } | null;
  /** Whether openPortal has something to show. */
  portal: boolean;
  /** What Pro costs by the month and by the year, and the usage it includes each month. */
  pro: { month: Money; year: Money; allowance: Money };
  /** Credit that can be bought at once, in whole dollars. */
  topUp: { min: Money; max: Money };
};

export type CheckoutInput = ({ kind: "pro"; interval: "month" | "year" } | { kind: "topup"; amount: Money }) & {
  userId: string;
  email: string;
  service: Service;
  locale: "en" | "zh-CN";
  successUrl: string;
  cancelUrl: string;
};
export type CheckoutResult = { ok: true; url: string } | { ok: false; reason: "subscribed" | "needs_pro" | "unavailable" };

/** Implemented by billing. Only the methods used here. */
export interface BillingService {
  /** What is left. `available` can be below zero. */
  getBalance(userId: string): Promise<{ available: Money; held: Money }>;
  /**
   * Each space's usage for the day so far. Replaces what was reported for that space and day; spaces
   * left out keep what they had. The whole day counts against the owner in the latest report.
   */
  reportDay(input: ReportDayInput): Promise<void>;
  /** One month (UTC, YYYY-MM), for a usage page. */
  getUsage(input: { userId: string; month: string }): Promise<SharedBill>;
  /** null until plans start: then the balance alone decides. */
  getPlan(input: { userId: string; service: Service }): Promise<Plan | null>;
  /** null: nothing can be bought in this environment. */
  getPayments(input: { userId: string; service: Service }): Promise<Payments | null>;
  /** A page of Stripe's to pay on. Billing hears of the payment by itself, maybe a little later. */
  checkout(input: CheckoutInput): Promise<CheckoutResult>;
  /** A page of Stripe's to change the card, see invoices or cancel. null: the user never paid. */
  openPortal(input: { userId: string; returnUrl: string }): Promise<{ url: string } | null>;
}
