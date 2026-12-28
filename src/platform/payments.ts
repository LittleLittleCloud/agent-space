import * as z from "zod/v4";

import type { SessionUser } from "../auth";
import type { Env } from "../env";
import type { Locale } from "../i18n";
import type { Payments, Service } from "./billing-service";
import { SpaceError } from "./errors";

/**
 * Buying Pro and credit. Billing does it, on pages of Stripe's: this app only sends the user there and
 * shows what billing says afterwards.
 */

/** null: nothing can be bought here, or billing cannot be reached. */
export async function paymentsOf(env: Env, userId: string, service: Service): Promise<Payments | null> {
  try {
    return (await env.BILLING?.getPayments({ userId, service })) ?? null;
  } catch (error) {
    console.error("no payments from billing", error);
    return null;
  }
}

const orderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pro"), interval: z.enum(["month", "year"]) }),
  z.object({ kind: z.literal("topup"), usd: z.coerce.number().int().positive() }),
]);

const unavailable = () => new SpaceError("invalid_input", "Payments are not available right now. Try again later.");
const REFUSED = {
  subscribed: "You already pay for this plan. Reload the page to see it.",
  needs_pro: "Credit is spent on Pro plans only: subscribe to one first.",
};

const usagePage = (env: Env) => `${env.APP_URL.replace(/\/$/, "")}/usage`;

/** The address to pay an order at. */
export async function checkout(env: Env, user: SessionUser, service: Service, locale: Locale, input: unknown): Promise<string> {
  const order = orderSchema.safeParse(input);
  if (!order.success) throw new SpaceError("invalid_input", "Choose what to buy.");
  const payments = await paymentsOf(env, user.id, service);
  if (!payments) throw unavailable();
  const { data } = order;
  const bought = data.kind === "pro" ? data : { kind: data.kind, amount: data.usd * 1e6 };
  if (bought.kind === "topup" && (bought.amount < payments.topUp.min || bought.amount > payments.topUp.max)) {
    throw new SpaceError("invalid_input", `Credit is sold from $${payments.topUp.min / 1e6} to $${payments.topUp.max / 1e6} at once.`);
  }
  const page = usagePage(env);
  const result = await env.BILLING!.checkout({ ...bought, userId: user.id, email: user.email, service, locale, successUrl: `${page}?paid=${bought.kind}`, cancelUrl: page });
  if (result.ok) return result.url;
  throw result.reason === "unavailable" ? unavailable() : new SpaceError("invalid_input", REFUSED[result.reason]);
}

/** Stripe's page about what the user has paid. */
export async function openPortal(env: Env, user: SessionUser): Promise<string> {
  const portal = await env.BILLING?.openPortal({ userId: user.id, returnUrl: usagePage(env) });
  if (!portal) throw unavailable();
  return portal.url;
}
