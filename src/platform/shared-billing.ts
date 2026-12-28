import type { Env } from "../env";
import { BILL_ITEMS, type Bill, type BillItem, type BillLine, daysInMonth, nextDay, type Price, PRICES_ARE_DRAFT, type SpaceBill, spaceUsageOn } from "./billing";
import type { DailyMeter, Money, Payments, Service, SharedBill } from "./billing-service";
import { utcDay } from "./meter";
import { paymentsOf } from "./payments";
import { planView } from "./plans";
import { SITE, type SiteId } from "../sites";

/** Each product's side of the shared billing service, for deployments that bind BILLING. */

const SERVICES: Record<SiteId, Service> = { app: "agentspace", feed: "feed", machine: "machine" };
/** The product this deployment is. A function: the site is not known yet while modules load. */
export const thisService = () => SERVICES[SITE];

/** What a product can use, so what its bill lists. Anything else is listed only if it was used. */
const ITEMS: Record<Service, readonly BillItem[]> = {
  agentspace: ["runs", "run_seconds", "code_versions", "state_writes", "image_transforms", "storage", "fetches"],
  feed: ["image_transforms", "storage"],
  machine: ["machine_calls", "machine_call_seconds", "desktop_seconds"],
};
/** Spaces per report: billing's limit. */
const REPORT_SPACES = 500;
/** A little under an hour, so that a cron run that comes early still counts. */
const REPORT_EVERY_MS = 58 * 60_000;
/** Time for the last counts of a day to be written before it is reported for good. */
const DAY_SETTLES_MS = 4 * 60_000;

async function reportDay(env: Env, day: string) {
  // Spaces that used nothing too: one that used storage before may have none now.
  const spaces = [...(await spaceUsageOn(env, day))].map(([spaceId, { ownerId, usage }]) => ({
    spaceId,
    ownerUserId: ownerId,
    usage: Object.entries(usage).filter(([meter, quantity]) => quantity > 0 && meter !== "publishes").map(([meter, quantity]) => ({ meter: meter as DailyMeter, quantity })),
  }));
  for (let i = 0; i < spaces.length; i += REPORT_SPACES) await env.BILLING!.reportDay({ service: thisService(), day, spaces: spaces.slice(i, i + REPORT_SPACES) });
}

/**
 * Cron: reports today's usage so far about once an hour, and each past day once more after it ended.
 * The first run starts with today. Every report holds the day's totals, so a repeated one changes
 * nothing, and one that failed is made up for by the next run.
 */
export async function reportUsage(env: Env, now = Date.now()) {
  if (!env.BILLING) return;
  try {
    const today = utcDay(now);
    const last = await env.DB.prepare("SELECT day, reported_at FROM usage_report ORDER BY day DESC LIMIT 1").first<{ day: string; reported_at: number }>();
    let day = last?.day ?? today;
    if (day < today && now < Date.parse(`${today}T00:00:00Z`) + DAY_SETTLES_MS) return;
    if (last?.day === today && now - last.reported_at < REPORT_EVERY_MS) return;
    for (; day <= today; day = nextDay(day)) {
      await reportDay(env, day);
      await env.DB.prepare("INSERT OR REPLACE INTO usage_report (day, reported_at) VALUES (?, ?)").bind(day, now).run();
    }
  } catch (error) {
    console.error("usage not reported to billing; the next run tries again", error);
  }
}

const usd = (money: Money) => money / 1e6;

/** Billing's meters that a bill shows in another unit; the others are items as they are. */
const ITEM_OF: Record<string, BillItem> = { run_ms: "run_seconds", storage_byte_days: "storage" };
const itemOf = (meter: string) => ITEM_OF[meter] ?? (BILL_ITEMS as readonly string[]).find((item) => item === meter);

function billLines(lines: SharedBill["lines"], bill: SharedBill, service: Service): BillLine[] {
  const unit = (item: BillItem) => (item === "run_seconds" ? 1000 : item === "storage" ? 1e9 * daysInMonth(`${bill.month}-01`) : 1);
  return BILL_ITEMS.map((item) => {
    const price = bill.prices.find((p) => itemOf(p.meter) === item);
    const usage = lines.flatMap((l) => l.usage).filter((u) => itemOf(u.meter) === item);
    const shown: Price = price?.micros ? { usd: usd(price.micros), per: price.per === "gb_month" ? 1 : price.per / unit(item) } : null;
    return { item, price: shown, used: usage.reduce((sum, u) => sum + u.quantity, 0) / unit(item), amountUsd: usd(usage.reduce((sum, u) => sum + u.amount, 0)) };
  }).filter((line) => line.used > 0 || ITEMS[service].includes(line.item));
}

/**
 * This month's bill as the usage page shows it, and that of each space in `owned`. The lines are this
 * product's; the credit is the user's whole balance. null when billing cannot be reached.
 */
export async function sharedBills(env: Env, userId: string, owned: string[], now = Date.now(), service = thisService()): Promise<{ bill: Bill; spaceBills: Map<string, SpaceBill>; payments: Payments | null } | null> {
  try {
    const today = utcDay(now);
    const [shared, balance, plan] = await Promise.all([env.BILLING!.getUsage({ userId, month: today.slice(0, 7) }), env.BILLING!.getBalance(userId), planView(env, userId, service, now)]);
    const ours = shared.lines.filter((l) => l.service === service);
    const total = (lines: SharedBill["lines"]) => usd(lines.reduce((sum, l) => sum + l.amount, 0));
    const granted = Math.max(0, shared.credits.reduce((sum, c) => sum + c.amount, 0));
    const left = Math.max(0, balance.available);
    const bill: Bill = {
      month: shared.month,
      through: today,
      lines: billLines(ours, shared, service),
      totalUsd: total(ours),
      otherProductsUsd: usd(shared.total) - total(ours),
      shared: true,
      ...(plan ? { plan } : {}),
      credit: {
        grantedUsd: usd(granted),
        usedUsd: usd(Math.max(0, granted - left)),
        leftUsd: usd(left),
        grants: shared.credits.map((c, i) => ({ id: String(i), reason: c.note, amountUsd: usd(c.amount), at: c.at })),
      },
      owedUsd: usd(Math.max(0, -balance.available)),
      draft: PRICES_ARE_DRAFT,
    };
    const spaceBills = owned.map((spaceId): [string, SpaceBill] => {
      const lines = ours.filter((l) => l.spaceId === spaceId);
      return [spaceId, { spaceId, lines: billLines(lines, shared, service), totalUsd: total(lines) }];
    });
    return { bill, spaceBills: new Map(spaceBills), payments: plan && (await paymentsOf(env, userId, service)) };
  } catch (error) {
    console.error("no bill from billing", error);
    return null;
  }
}
