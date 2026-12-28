import type { Env } from "../env";
import { monthUsage, ownerHasCredit } from "./billing";
import type { Plan, Service } from "./billing-service";
import { SpaceError } from "./errors";
import type { Schedule } from "./schedule";
import type { SpaceRecord } from "./space-type";

/**
 * What the owner's plan lets their spaces do. Each product has its own plan, which the shared billing
 * service knows. Until plans start there (or without BILLING) nothing here applies: only app runs stop,
 * when the owner's credit is used up. If billing cannot be reached, everything goes on.
 */

const MB = 1024 * 1024;

/** The product, as billing calls it, that each type of space belongs to. */
const SERVICE_OF: Record<string, Service> = { app: "agentspace", feeding: "feed", machine: "machine" };

/** App Space's, counted over all apps the user owns; per month is per UTC month. */
export const FREE_LIMITS = { apps: 3, runs: 10_000, publishes: 100, schedules: 1, scheduleMinutes: 60, fileBytes: 200 * MB } as const;
/** Baby Log's: text is not limited. */
export const FREE_FEED_LIMITS = { fileBytes: 1024 * MB } as const;
/** Machine Space's. calls: what the site passes on to the computers in a month (callMachine). No remote desktop. */
export const FREE_MACHINE_LIMITS = { machines: 1, calls: 2000 } as const;
/** Everything else is paid for, and the limits of each space apply (APP_LIMITS, SCHEDULE_LIMITS, BLOB_LIMITS). */
export const PRO_LIMITS = { apps: 20, machines: 20 } as const;

const appLimit = (plan: Plan) => (plan.plan === "free" ? FREE_LIMITS : PRO_LIMITS).apps;
const machineLimit = (plan: Plan) => (plan.plan === "free" ? FREE_MACHINE_LIMITS : PRO_LIMITS).machines;

export async function planOf(env: Env, userId: string, service: Service): Promise<Plan | null> {
  if (!env.BILLING) return null;
  try {
    return await env.BILLING.getPlan({ userId, service });
  } catch (error) {
    console.error("no plan from billing; no limits applied", error);
    return null;
  }
}

const ownerOf = async (env: Env, spaceId: string) =>
  (await env.DB.prepare("SELECT user_id FROM membership WHERE space_id = ? AND role = 'owner'").bind(spaceId).first<{ user_id: string }>())?.user_id;

/** The owner's apps, the ones that run first: those they chose to keep, then the oldest. */
async function appsOf(env: Env, ownerId: string) {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.name FROM membership m JOIN space s ON s.id = m.space_id WHERE m.user_id = ? AND m.role = 'owner' AND s.type = 'app'
     ORDER BY m.kept_at IS NULL, m.kept_at DESC, s.created_at, s.id`,
  )
    .bind(ownerId)
    .all<{ id: string; name: string }>();
  return results;
}

/** The computers in all the owner's spaces, the ones that work first: those they chose to keep, then the oldest. */
async function machinesOf(env: Env, ownerId: string) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name || ' · ' || s.name AS name FROM membership m JOIN space s ON s.id = m.space_id JOIN machine c ON c.space_id = s.id
     WHERE m.user_id = ? AND m.role = 'owner' AND c.revoked_at IS NULL ORDER BY c.kept_at IS NULL, c.kept_at DESC, c.recorded_at, c.id`,
  )
    .bind(ownerId)
    .all<{ id: string; name: string }>();
  return results;
}

/** Bytes of the files in all the owner's spaces of one type, uploads under way included. */
const fileBytesOf = async (env: Env, ownerId: string, type: string) =>
  Number(
    (
      await env.DB.prepare(
        "SELECT SUM(b.bytes) AS n FROM membership m JOIN space s ON s.id = m.space_id AND s.type = ? JOIN blob b ON b.space_id = s.id WHERE m.user_id = ? AND m.role = 'owner'",
      )
        .bind(type, ownerId)
        .first<{ n: number | null }>()
    )?.n ?? 0,
  );

const limit = (message: string, details?: Record<string, unknown>) => new SpaceError("plan_limit", message, details);
const USAGE_PAGE = "The owner can see it on their Usage page.";
const count = (n: number) => n.toLocaleString("en");

const noCredit = () =>
  new SpaceError("credit_exhausted", "This app is paused: its owner's credit is used up. It runs again as soon as the owner has credit; they can see it on their Usage page.");

/** Before code of an app runs: throws if the owner's plan or credit does not allow it now. */
export async function checkRun(env: Env, spaceId: string, now = Date.now()) {
  const ownerId = await ownerOf(env, spaceId);
  const plan = ownerId ? await planOf(env, ownerId, "agentspace") : null;
  if (!ownerId || !plan) {
    if (!(await ownerHasCredit(env, spaceId, now))) throw noCredit();
    return;
  }
  const apps = appLimit(plan);
  if (!(await appsOf(env, ownerId)).slice(0, apps).some((a) => a.id === spaceId)) {
    throw limit(`This app is paused: its owner's plan runs ${apps} apps, and they have more. They choose which ones run on their Usage page.`);
  }
  if (plan.plan === "pro") {
    if (plan.available <= 0) throw noCredit();
  } else if ((await monthUsage(env, ownerId, now)).runs >= FREE_LIMITS.runs) {
    throw limit(`This app is paused: its owner's apps have used the ${count(FREE_LIMITS.runs)} runs of their Free plan this month. They run again on the 1st (UTC). ${USAGE_PAGE}`);
  }
}

/** Before actions.js is published, after checkRun. */
export async function checkPublish(env: Env, spaceId: string, now = Date.now()) {
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId, "agentspace"))?.plan !== "free") return;
  if ((await monthUsage(env, ownerId, now)).publishes >= FREE_LIMITS.publishes) {
    throw limit(`The Free plan has ${FREE_LIMITS.publishes} publishes of actions.js a month, and they are used up until the 1st (UTC). The live version keeps running, and index.html can still be published.`);
  }
}

const oftenEnough = (schedule: Schedule) => !("everyMinutes" in schedule) || schedule.everyMinutes >= FREE_LIMITS.scheduleMinutes;
const SCHEDULE_RULE = `The Free plan has ${FREE_LIMITS.schedules} scheduled action over all the owner's apps, at most once an hour`;

/** The scheduled actions of the owner's running apps that the Free plan allows, in a fixed order. */
async function freeSchedules(env: Env, ownerId: string) {
  const apps = (await appsOf(env, ownerId)).slice(0, FREE_LIMITS.apps).map((a) => a.id);
  const { results } = await env.DB.prepare("SELECT space_id, action, schedule FROM app_schedule WHERE space_id IN (SELECT value FROM json_each(?)) ORDER BY action")
    .bind(JSON.stringify(apps))
    .all<{ space_id: string; action: string; schedule: string }>();
  return results.filter((r) => oftenEnough(JSON.parse(r.schedule) as Schedule)).sort((a, b) => apps.indexOf(a.space_id) - apps.indexOf(b.space_id));
}

/** Whether an app may be published with these schedules. */
export async function checkSchedules(env: Env, spaceId: string, schedules: Schedule[]) {
  if (!schedules.length) return;
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId, "agentspace"))?.plan !== "free") return;
  const elsewhere = (await freeSchedules(env, ownerId)).filter((r) => r.space_id !== spaceId).length;
  if (!schedules.every(oftenEnough) || schedules.length + elsewhere > FREE_LIMITS.schedules) {
    throw limit(`${SCHEDULE_RULE}.${elsewhere ? " Another of their apps already has it." : ""} Nothing was published.`);
  }
}

/** Before a scheduled run: after moving to Free, more may be scheduled than it allows. */
export async function checkScheduled(env: Env, spaceId: string, action: string) {
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId, "agentspace"))?.plan !== "free") return;
  const allowed = (await freeSchedules(env, ownerId)).slice(0, FREE_LIMITS.schedules);
  if (!allowed.some((r) => r.space_id === spaceId && r.action === action)) throw limit(`${SCHEDULE_RULE}, so this one did not run.`);
}

const FILE_LIMITS: Record<string, { bytes: number; text: string }> = {
  app: { bytes: FREE_LIMITS.fileBytes, text: "The Free plan of this app's owner has 200 MB for the files of all their apps, and it is full." },
  feeding: { bytes: FREE_FEED_LIMITS.fileBytes, text: "The Free plan of this baby log's owner has 1 GB for the photos and videos of all their logs, and it is full. Everything else works as before." },
};

/** Before `bytes` more are stored in a space; 0 asks whether it is full already. */
export async function checkFiles(env: Env, space: Pick<SpaceRecord, "id" | "type">, bytes: number) {
  const limits = FILE_LIMITS[space.type];
  const ownerId = limits && (await ownerOf(env, space.id));
  const plan = ownerId ? await planOf(env, ownerId, SERVICE_OF[space.type]!) : null;
  if (!limits || !ownerId || !plan) return;
  if (plan.plan === "pro") {
    if (plan.available <= 0) throw new SpaceError("credit_exhausted", "No files can be added: the credit of this space's owner is used up. The files already here stay.");
    return;
  }
  const used = await fileBytesOf(env, ownerId, space.type);
  if (bytes ? used + bytes > limits.bytes : used >= limits.bytes) throw new SpaceError("quota_exceeded", `${limits.text} ${USAGE_PAGE}`);
}

/** Before a user gets another app. */
export async function checkNewApp(env: Env, userId: string) {
  const plan = await planOf(env, userId, "agentspace");
  if (!plan) return;
  const apps = appLimit(plan);
  if ((await appsOf(env, userId)).length >= apps) throw limit(`The user's plan has ${apps} apps, and they own that many. Change one of them, or delete one first.`);
}

/** Before the site passes something on to a computer. */
export async function checkMachineCall(env: Env, spaceId: string, machineId: string, now = Date.now()) {
  const ownerId = await ownerOf(env, spaceId);
  const plan = ownerId ? await planOf(env, ownerId, "machine") : null;
  if (!ownerId || !plan) return;
  const machines = machineLimit(plan);
  if (!(await machinesOf(env, ownerId)).slice(0, machines).some((m) => m.id === machineId)) {
    throw limit(`This computer is paused: its owner's plan has ${machines === 1 ? "1 computer" : `${machines} computers`}, and they have more. They choose which ones work on their Usage page.`);
  }
  if (plan.plan === "pro") {
    if (plan.available <= 0) throw new SpaceError("credit_exhausted", `No new commands: the credit of this computer's owner is used up. ${USAGE_PAGE}`);
  } else if ((await monthUsage(env, ownerId, now)).machine_calls >= FREE_MACHINE_LIMITS.calls) {
    throw limit(`No new commands: this computer's owner has used the ${count(FREE_MACHINE_LIMITS.calls)} commands of their Free plan this month. They start again on the 1st (UTC). ${USAGE_PAGE}`);
  }
}

/** Before a remote desktop is opened, or its link is given to someone. */
export async function checkDesktop(env: Env, spaceId: string, machineId: string) {
  const ownerId = await ownerOf(env, spaceId);
  if (ownerId && (await planOf(env, ownerId, "machine"))?.plan === "free") throw limit("The remote desktop is part of the Pro plan, and this computer's owner is on Free.");
  await checkMachineCall(env, spaceId, machineId);
}

/** Before a computer is added to a space: it counts for the space's owner. */
export async function checkNewMachine(env: Env, spaceId: string) {
  const ownerId = await ownerOf(env, spaceId);
  const plan = ownerId ? await planOf(env, ownerId, "machine") : null;
  if (!ownerId || !plan) return;
  const machines = machineLimit(plan);
  if ((await machinesOf(env, ownerId)).length >= machines) {
    throw limit(`The plan of this space's owner has ${machines === 1 ? "1 computer" : `${machines} computers`} over all their spaces, and they have that many. Remove one first.`);
  }
}

/** Apps of App Space, computers of Machine Space; Baby Log has nothing to choose from. */
async function itemsOf(env: Env, userId: string, service: Service, plan: Plan) {
  if (service === "feed") return { items: [], itemLimit: null };
  const [items, itemLimit] = service === "machine" ? [await machinesOf(env, userId), machineLimit(plan)] : [await appsOf(env, userId), appLimit(plan)];
  return { items: items.map((item, i) => ({ ...item, runs: i < itemLimit })), itemLimit };
}

/** Chooses which apps or computers work when the plan has fewer than the user owns. */
export async function keepItems(env: Env, userId: string, service: Service, ids: unknown, now = Date.now()) {
  const plan = await planOf(env, userId, service);
  const { items, itemLimit } = plan ? await itemsOf(env, userId, service, plan) : { items: [], itemLimit: null };
  if (itemLimit === null) throw new SpaceError("invalid_input", "There is nothing to choose: everything works.");
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size > itemLimit) throw new SpaceError("invalid_input", itemLimit === 1 ? "Choose one." : `Choose 1 to ${itemLimit}.`);
  if (!ids.every((id) => items.some((item) => item.id === id))) throw new SpaceError("not_found", "Choose from what you own.");
  const kept = "SET kept_at = CASE WHEN";
  await env.DB.prepare(
    service === "machine"
      ? `UPDATE machine ${kept} id IN (SELECT value FROM json_each(?)) THEN ? END WHERE space_id IN (SELECT space_id FROM membership WHERE user_id = ? AND role = 'owner')`
      : `UPDATE membership ${kept} space_id IN (SELECT value FROM json_each(?)) THEN ? END WHERE user_id = ? AND role = 'owner'`,
  )
    .bind(JSON.stringify(ids), now, userId)
    .run();
}

/** For the usage page. */
export type PlanView = {
  service: Service;
  plan: Plan["plan"];
  /** The apps or computers the user owns, and whether each works under the plan. */
  items: { id: string; name: string; runs: boolean }[];
  /** null: the product has none. */
  itemLimit: number | null;
  /** Free only: this month's counts, and what there is now. */
  counts: { id: "runs" | "publishes" | "schedules" | "calls" | "files"; used: number; max: number }[];
  /** Pro only. */
  pro: { allowanceUsd: number; usedUsd: number; creditUsd: number } | null;
};

export async function planView(env: Env, userId: string, service: Service, now = Date.now()): Promise<PlanView | null> {
  const plan = await planOf(env, userId, service);
  if (!plan) return null;
  const view = { service, plan: plan.plan, ...(await itemsOf(env, userId, service, plan)), counts: [], pro: null };
  if (plan.plan === "pro") {
    const left = Math.max(0, plan.allowance - plan.used);
    return { ...view, pro: { allowanceUsd: plan.allowance / 1e6, usedUsd: Math.min(plan.used, plan.allowance) / 1e6, creditUsd: (plan.available - left) / 1e6 } };
  }
  if (service === "feed") return { ...view, counts: [{ id: "files", used: await fileBytesOf(env, userId, "feeding"), max: FREE_FEED_LIMITS.fileBytes }] };
  const usage = await monthUsage(env, userId, now);
  if (service === "machine") return { ...view, counts: [{ id: "calls", used: usage.machine_calls, max: FREE_MACHINE_LIMITS.calls }] };
  const [fileBytes, schedules] = await Promise.all([fileBytesOf(env, userId, "app"), freeSchedules(env, userId)]);
  return {
    ...view,
    counts: [
      { id: "runs", used: usage.runs, max: FREE_LIMITS.runs },
      { id: "publishes", used: usage.publishes, max: FREE_LIMITS.publishes },
      { id: "schedules", used: schedules.length, max: FREE_LIMITS.schedules },
      { id: "files", used: fileBytes, max: FREE_LIMITS.fileBytes },
    ],
  };
}
