import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Email } from "../src/email";
import { usageEmail } from "../src/email";
import type { BillingService, Plan } from "../src/platform/billing-service";
import { FREE_FEED_LIMITS, FREE_LIMITS, FREE_MACHINE_LIMITS } from "../src/platform/plans";
import { sweepUsageEmails, usageNotices } from "../src/platform/usage-emails";
import { messagesFor } from "../src/i18n/messages";
import { appEnv, appWith, createFeedingSpace, signUp } from "./helpers";

const getPlan = vi.fn<BillingService["getPlan"]>();
const { BILLING: _, ...withoutBilling } = appEnv;
const env = { ...appEnv, BILLING: { getPlan } as unknown as BillingService };
const HOUR = 3_600_000;
const NOW = Date.parse("2027-08-10T10:00:00Z");
const NEXT_MONTH = Date.parse("2027-09-02T10:00:00Z");
const pro = (used: number, credit = 0): Plan => ({ plan: "pro", allowance: 5_000_000, used, available: Math.max(0, 5_000_000 - used) + credit });

let sent: Email[] = [];
const send = vi.fn(async (_: unknown, email: Email) => void sent.push(email));
const sweep = (now: number, service: "agentspace" | "feed" | "machine" = "agentspace") => sweepUsageEmails(env, now, service, send);
const subjects = (to: string) => sent.filter((e) => e.to === to).map((e) => e.subject);
const items = messagesFor("en").email.usage.items;

const setRuns = (spaceId: string, runs: number, day = "2027-08-10") =>
  appEnv.DB.prepare("INSERT INTO code_usage (space_id, day, runs, failures, duration_ms, fetches) VALUES (?1, ?2, ?3, 0, 0, 0) ON CONFLICT DO UPDATE SET runs = ?3").bind(spaceId, day, runs).run();
const addFile = async (spaceId: string, userId: string, bytes: number) => {
  const id = crypto.randomUUID();
  await appEnv.DB.prepare(
    "INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at, ready_at) VALUES (?, ?, 'document', 'application/pdf', ?, 'x', ?, 'Web', 0, 0)",
  ).bind(id, spaceId, bytes, userId).run();
  return id;
};
const emailOf = async (userId: string) => (await appEnv.DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>())!.email;
async function app(locale = "en") {
  const { owner, spaceId } = await appWith(`export const hi = { description: "Hi", run: () => "hi" };`);
  await appEnv.DB.prepare("UPDATE space SET locale = ? WHERE id = ?").bind(locale, spaceId).run();
  return { owner, spaceId, email: await emailOf(owner.id) };
}

beforeEach(async () => {
  vi.resetAllMocks();
  send.mockImplementation(async (_, email) => void sent.push(email));
  getPlan.mockResolvedValue({ plan: "free" });
  sent = [];
  await appEnv.DB.prepare("DELETE FROM usage_email").run();
});

describe("usage emails", () => {
  it("says once that 80% is used and once that all is, and starts over next month", async () => {
    const { spaceId, email } = await app();
    await setRuns(spaceId, FREE_LIMITS.runs * 0.8 - 1);
    await sweep(NOW);
    expect(subjects(email)).toEqual([]);
    await setRuns(spaceId, FREE_LIMITS.runs * 0.8);
    await sweep(NOW + HOUR / 2);
    expect(subjects(email)).toEqual([]); // checked half an hour ago
    await sweep(NOW + HOUR);
    await sweep(NOW + 2 * HOUR);
    const nearly = items["agentspace.runs"][0]!.title;
    const all = items["agentspace.runs"][1]!.title;
    expect(subjects(email)).toEqual([nearly]);
    await setRuns(spaceId, FREE_LIMITS.runs);
    await sweep(NOW + 3 * HOUR);
    await sweep(NOW + 4 * HOUR);
    expect(subjects(email)).toEqual([nearly, all]);
    await setRuns(spaceId, FREE_LIMITS.runs * 0.9, "2027-09-02");
    await sweep(NEXT_MONTH);
    expect(subjects(email)).toEqual([nearly, all, nearly]);
  });

  it("puts everything found at once in one email, in the space's language", async () => {
    const { owner, spaceId, email } = await app("zh-CN");
    await setRuns(spaceId, FREE_LIMITS.runs);
    await addFile(spaceId, owner.id, FREE_LIMITS.fileBytes * 0.85);
    await sweep(NOW);
    expect(subjects(email)).toEqual(["应用已暂停：本月的运行次数已用完"]);
    const { text, html } = sent.find((e) => e.to === email)!;
    expect(text).toContain("应用的文件存储已用 80%");
    expect(html).toContain("应用的文件存储已用 80%");
    expect(text).toContain("/usage");
  });

  it("starts storage over only after files made room, not with the month", async () => {
    const owner = await signUp("Usage");
    const spaceId = await createFeedingSpace(owner);
    const email = await emailOf(owner.id);
    await addFile(spaceId, owner.id, FREE_FEED_LIMITS.fileBytes * 0.6);
    const file = await addFile(spaceId, owner.id, FREE_FEED_LIMITS.fileBytes * 0.395);
    await sweep(NOW, "feed");
    await sweep(NEXT_MONTH, "feed");
    expect(sent.filter((e) => e.to === email)).toHaveLength(1);
    await appEnv.DB.prepare("DELETE FROM blob WHERE id = ?").bind(file).run();
    await sweep(NEXT_MONTH + HOUR, "feed");
    await addFile(spaceId, owner.id, FREE_FEED_LIMITS.fileBytes * 0.25);
    await sweep(NEXT_MONTH + 2 * HOUR, "feed");
    expect(sent.filter((e) => e.to === email)).toHaveLength(2);
  });

  it("on Pro tells apart usage that comes out of credit and usage that stops", async () => {
    const { email } = await app();
    const steps: [Plan, number | null][] = [
      [pro(3_900_000), null],
      [pro(4_000_000), 0],
      [pro(5_200_000, 1_000_000), 1],
      [pro(6_200_000), 2],
      [pro(6_200_000), null],
      [pro(6_200_000, 10_000_000), null], // credit added
      [pro(16_200_000), 2],
    ];
    for (const [i, [plan, expected]] of steps.entries()) {
      getPlan.mockResolvedValue(plan);
      sent = [];
      await sweep(NOW + i * HOUR);
      expect(subjects(email), `step ${i}`).toEqual(expected === null ? [] : [items["agentspace.pro"][expected]!.title]);
    }
  });

  it("tries again an hour after an email could not be sent, and goes on with the others", async () => {
    const [a, b] = [await app(), await app()];
    for (const { spaceId } of [a, b]) await setRuns(spaceId, FREE_LIMITS.runs);
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockImplementation(async (_, email) => {
      if (email.to === a.email) throw new Error("mail is down");
      sent.push(email);
    });
    await sweep(NOW);
    expect([subjects(a.email).length, subjects(b.email).length]).toEqual([0, 1]);
    send.mockImplementation(async (_, email) => void sent.push(email));
    await sweep(NOW + HOUR);
    expect([subjects(a.email).length, subjects(b.email).length]).toEqual([1, 1]);
  });

  it("sends nothing before plans start, while billing is down, or without billing", async () => {
    const { spaceId } = await app();
    await setRuns(spaceId, FREE_LIMITS.runs);
    getPlan.mockResolvedValue(null);
    await sweep(NOW);
    vi.spyOn(console, "error").mockImplementation(() => {});
    getPlan.mockRejectedValue(new Error("down"));
    await sweep(NOW);
    await sweepUsageEmails(withoutBilling, NOW, "agentspace", send);
    expect(send).not.toHaveBeenCalled();
    getPlan.mockResolvedValue({ plan: "free" });
    await sweep(NOW);
    expect(send).toHaveBeenCalled();
  });

  it("counts Machine Space's commands, and not the one schedule of Free", () => {
    const view = { plan: "free" as const, items: [], itemLimit: null, pro: null };
    expect(usageNotices({ ...view, service: "machine", counts: [{ id: "calls", used: FREE_MACHINE_LIMITS.calls, max: FREE_MACHINE_LIMITS.calls }] }, {}, "2027-08").notices).toEqual([{ item: "machine.calls", level: 2 }]);
    expect(usageNotices({ ...view, service: "agentspace", counts: [{ id: "schedules", used: 1, max: 1 }] }, {}, "2027-08").notices).toEqual([]);
  });

  it("has a text for every item and level in both languages", () => {
    for (const locale of ["en", "zh-CN"] as const)
      for (const [item, levels] of Object.entries(messagesFor(locale).email.usage.items)) {
        expect(levels).toHaveLength(item.endsWith(".pro") ? 3 : 2);
        levels.forEach((l, i) => expect(usageEmail("a@example.com", [{ item: item as keyof typeof items, level: i + 1 }], locale).html).toContain(l.body.slice(0, 8)));
      }
  });
});
